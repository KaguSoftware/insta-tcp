"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api";
import type { Highlight, NewHighlight } from "@/lib/types";
import { useGone } from "../highlights/pending";
import { useStore } from "../shared/useStore";

/** Not yet saved: its id is only ours. */
export const isSaving = (highlight: Highlight) => highlight.id.startsWith("new-");

async function all(jobId: string, signal: AbortSignal): Promise<Highlight[]> {
  const found: Highlight[] = [];
  for (;;) {
    const page = await api.highlights({ job: jobId, offset: found.length }, signal);
    found.push(...page.highlights);
    if (!page.highlights.length || found.length >= page.total) return found;
  }
}

const same = (a: NewHighlight, b: NewHighlight) =>
  a.lang === b.lang && a.segment === b.segment && a.start === b.start && a.endSegment === b.endSegment && a.end === b.end;

/** One transcript's highlights, fetched again whenever the server says they changed. */
export function useHighlights(jobId: string) {
  const version = useStore((s) => s.highlights[jobId] ?? 0);
  const epoch = useStore((s) => s.epoch);
  const gone = useGone();
  const [held, setHeld] = useState<Highlight[]>([]);
  const [loaded, setLoaded] = useState(false);
  const next = useRef(0);

  useEffect(() => {
    const abort = new AbortController();
    let again: ReturnType<typeof setTimeout>;
    const ask = (wait: number) =>
      all(jobId, abort.signal).then(
        (found) => {
          if (abort.signal.aborted) return;
          setHeld((before) => [...found, ...before.filter(isSaving)]);
          setLoaded(true);
        },
        () => {
          // The service may still be starting.
          if (!abort.signal.aborted) again = setTimeout(() => ask(Math.min(wait * 2, 8000)), wait);
        },
      );
    void ask(1000);
    return () => {
      abort.abort();
      clearTimeout(again);
    };
  }, [jobId, version, epoch]);

  const list = useMemo(() => held.filter((h) => !gone.has(h.id)), [held, gone]);

  /** Drawn at once, and taken back if the server refuses. Throws what went wrong. */
  const add = useCallback(
    async (highlight: NewHighlight) => {
      // The same words twice would only be two grounds on top of each other.
      if (highlight.note === null && list.some((h) => same(h, highlight))) return;
      const temp: Highlight = { ...highlight, id: `new-${++next.current}`, jobId, createdAt: new Date().toISOString() };
      setHeld((before) => [temp, ...before]);
      try {
        const saved = await api.addHighlight(jobId, highlight);
        setHeld((before) => [saved, ...before.filter((h) => h.id !== temp.id && h.id !== saved.id)]);
      } catch (cause) {
        setHeld((before) => before.filter((h) => h.id !== temp.id));
        throw cause;
      }
    },
    [jobId, list],
  );

  const setNote = useCallback(async (id: string, note: string | null) => {
    const saved = await api.noteHighlight(id, note);
    setHeld((before) => before.map((h) => (h.id === id ? saved : h)));
  }, []);

  return { list, loaded, add, setNote };
}
