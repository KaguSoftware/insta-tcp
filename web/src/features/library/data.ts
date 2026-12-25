"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { api, toApiError } from "@/lib/api";
import { merged, newestFirst, upsert } from "@/lib/store";
import type { Job, JobList } from "@/lib/types";
import { useStore } from "../shared/useStore";

const PAGE = 50;

/** Every job we know of that is not deleted, newest first. */
export function useJobs(): Job[] {
  const jobs = useStore((s) => s.jobs);
  const hidden = useStore((s) => s.hidden);
  return useMemo(() => Object.values(jobs).filter((j) => !hidden.has(j.id)).sort(newestFirst), [jobs, hidden]);
}

/** Pages older than the snapshot, fetched as the end of the list comes near. */
export function useOlder(ready: boolean, loaded: number) {
  const [state, setState] = useState<{ offset: number; done: boolean }>({ offset: PAGE, done: false });
  const busy = useRef(false);
  const end = useRef<HTMLDivElement>(null);
  // A reconnect drops the older pages, so start counting again.
  if (loaded <= PAGE && state.offset > PAGE) setState({ offset: PAGE, done: false });
  const more = ready && loaded >= PAGE && !state.done;
  useEffect(() => {
    const node = end.current;
    if (!node || !more) return;
    const seen = new IntersectionObserver(
      async ([entry]) => {
        if (!entry.isIntersecting || busy.current) return;
        busy.current = true;
        try {
          const page = await api.list("", state.offset);
          upsert(...page.jobs);
          const offset = state.offset + page.jobs.length;
          setState({ offset, done: offset >= page.total || !page.jobs.length });
        } catch {
          // The stream reports a lost connection; scrolling again retries.
        } finally {
          busy.current = false;
        }
      },
      { rootMargin: "600px" },
    );
    seen.observe(node);
    return () => seen.disconnect();
  }, [more, state.offset]);
  return end;
}

// Kept past the page, so coming back from a transcript finds each list as it was.
const lists = new Map<string, Job[]>();

/** Every page of a list from the server. Null key asks for nothing. */
function useList(key: string | null, page: (offset: number, signal: AbortSignal) => Promise<JobList>) {
  const ready = useStore((s) => s.ready);
  // Deleting a folder moves what it held, so any change to them is a reason to ask again.
  const folders = useStore((s) => s.folders);
  const epoch = useStore((s) => s.epoch);
  const [answer, setAnswer] = useState<{ key: string; failed: string } | null>(null);
  const fetcher = useRef(page);
  useEffect(() => {
    fetcher.current = page;
  });
  useEffect(() => {
    if (!key || !ready) return;
    const abort = new AbortController();
    void (async () => {
      const jobs: Job[] = [];
      try {
        for (;;) {
          const next = await fetcher.current(jobs.length, abort.signal);
          jobs.push(...next.jobs);
          if (!next.jobs.length || jobs.length >= next.total) break;
        }
        if (abort.signal.aborted) return;
        lists.set(key, jobs);
        setAnswer({ key, failed: "" });
      } catch (cause) {
        if (!abort.signal.aborted) setAnswer({ key, failed: toApiError(cause).message });
      }
    })();
    return () => abort.abort();
  }, [key, ready, folders, epoch]);
  return { found: (key ? lists.get(key) : null) ?? null, failed: answer && answer.key === key ? answer.failed : "" };
}

/** A fetched list kept current. `known` is false until the server has answered. */
function useKept(key: string | null, page: (offset: number, signal: AbortSignal) => Promise<JobList>, keep: (job: Job) => boolean) {
  const all = useJobs();
  const hidden = useStore((s) => s.hidden);
  const { found, failed } = useList(key, page);
  return { jobs: key ? merged(all, found, hidden, keep) : [], known: found !== null, failed };
}

/** Everything directly in a folder, newest first. "none" is what is in no folder. */
export const useFolderJobs = (id: string | undefined) =>
  useKept(
    id ? `folder:${id}` : null,
    (offset, signal) => api.listFolder(id!, offset, signal),
    (job) => (job.folderId ?? "none") === id,
  );

/** Every transcript not yet marked as used, asked for only while `on`. */
export const useUnused = (on: boolean) =>
  useKept(
    on ? "unused" : null,
    (offset, signal) => api.listUnused(offset, signal),
    (job) => !job.usedAt,
  );

export const usePinned = () =>
  useKept(
    "pinned",
    // The server's limit of 200 is far more than anyone keeps at hand.
    async (offset, signal) => (offset ? { jobs: [], total: 0 } : api.listPinned(signal)),
    (job) => Boolean(job.pinnedAt),
  );

export interface Found {
  query: string;
  /** Only the unused ones were asked for. */
  unused: boolean;
  jobs: Job[];
  total: number;
  failed?: string;
}

// Kept past the page, so coming back to a search shows its results at once.
let lastFound: Found | null = null;

/** Server search. Old results stay on screen until new ones land. */
export function useSearch(query: string, unused = false): Found | null {
  const [result, setResult] = useState<Found | null>(() => (lastFound?.query === query && lastFound.unused === unused ? lastFound : null));
  // Asked before the first snapshot, the worker may not be there to answer.
  const ready = useStore((s) => s.ready);
  if (!query && result) setResult(null);
  useEffect(() => {
    if (!query || !ready) return;
    const abort = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const found = await api.list(query, 0, abort.signal, unused ? false : undefined);
        lastFound = { query, unused, jobs: found.jobs, total: found.total };
        setResult(lastFound);
      } catch (cause) {
        if (!abort.signal.aborted) setResult({ query, unused, jobs: [], total: 0, failed: toApiError(cause).message });
      }
    }, 180);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [query, unused, ready]);
  return query ? result : null;
}
