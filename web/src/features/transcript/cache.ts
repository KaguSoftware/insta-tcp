// The one cache of finished transcripts, and what is fetched ahead of a click.
import { useEffect, useRef, type PointerEvent } from "react";
import { api } from "@/lib/api";
import { createTranscriptCache } from "@/lib/cache";
import { isSending, observe } from "@/lib/store";
import type { Job } from "@/lib/types";

export const transcripts = createTranscriptCache((id) => api.transcript(id));

observe((next, before) => {
  if (next.jobs !== before.jobs || next.hidden !== before.hidden) transcripts.sync(next, before);
});

/** Fetches what opening this job will need: its words and the cover at full size. */
export function prefetch(job: Job) {
  if (isSending(job) || job.status !== "done" || job.translation === "queued" || job.translation === "running") return;
  // A failure is the page's to show, if it is ever opened.
  transcripts.load(job).catch(() => {});
  if (job.hasThumbnail) new Image().src = api.coverUrl(job.id, job.mediaKey);
}

/** For a row or tile: ahead of a click once it is pointed at for a moment, focused or pressed. */
export function usePrefetch(job: Job) {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    onPointerEnter: (e: PointerEvent) => {
      // A finger has no hover: its press is what counts.
      if (e.pointerType !== "touch") timer.current = setTimeout(() => prefetch(job), 80);
    },
    onPointerLeave: () => clearTimeout(timer.current),
    onPointerDown: () => prefetch(job),
    onFocus: () => prefetch(job),
  };
}
