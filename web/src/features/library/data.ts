"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { api, toApiError } from "@/lib/api";
import { newestFirst, upsert } from "@/lib/store";
import type { Job } from "@/lib/types";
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

export interface Found {
  query: string;
  jobs: Job[];
  total: number;
  failed?: string;
}

// Kept past the page, so coming back to a search shows its results at once.
let lastFound: Found | null = null;

/** Server search. Old results stay on screen until new ones land. */
export function useSearch(query: string): Found | null {
  const [result, setResult] = useState<Found | null>(() => (lastFound?.query === query ? lastFound : null));
  // Asked before the first snapshot, the worker may not be there to answer.
  const ready = useStore((s) => s.ready);
  if (!query && result) setResult(null);
  useEffect(() => {
    if (!query || !ready) return;
    const abort = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const found = await api.list(query, 0, abort.signal);
        lastFound = { query, jobs: found.jobs, total: found.total };
        setResult(lastFound);
      } catch (cause) {
        if (!abort.signal.aborted) setResult({ query, jobs: [], total: 0, failed: toApiError(cause).message });
      }
    }, 180);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [query, ready]);
  return query ? result : null;
}
