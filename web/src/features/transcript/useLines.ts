"use client";

import { useEffect, useState } from "react";
import { api, toApiError } from "@/lib/api";
import { getState, liveKey } from "@/lib/store";
import type { ApiError, Job, Segment, Transcript } from "@/lib/types";
import { useStore } from "../shared/useStore";
import { transcripts } from "./cache";

const none: readonly Segment[] = [];

/** Lines as they are heard, replaced by the saved transcript once there is one. */
export function useLines(id: string, job: Job | undefined) {
  const heard = useStore((s) => s.live[liveKey(id, "original")] ?? none);
  const heardScreen = useStore((s) => s.live[liveKey(id, "screen")] ?? none);
  const done = job?.status === "done";
  const reading = job?.screen === "queued" || job?.screen === "running";
  const shown = job?.screen === "done";
  const english = job?.translation === "done";
  // Read while rendering, so a transcript read before is there in the first frame.
  const kept = done && job ? transcripts.peek(job) : null;
  const [saved, setSaved] = useState<Transcript | null>(kept);
  const [failure, setFailure] = useState<ApiError | null>(null);
  const [attempt, setAttempt] = useState(0);
  // A run that starts over leaves nothing of the old text behind.
  if (!done && saved) setSaved(null);

  useEffect(() => {
    if (!done) return;
    let live = true;
    const now = getState().jobs[id];
    (now ? transcripts.load(now) : api.transcript(id)).then(
      (next) => {
        if (!live) return;
        setSaved(next);
        setFailure(null);
      },
      (cause) => live && setFailure(toApiError(cause)),
    );
    return () => {
      live = false;
    };
  }, [id, done, english, shown, attempt]);

  const current = done ? (kept ?? (saved?.jobId === id ? saved : null)) : null;
  return {
    original: current?.original ?? heard,
    /** Only the finished translation: half of one would replace the whole text. */
    english: (english && current?.english) || none,
    /** The text shown in the video, live while it is read. Null when it has not been. */
    screen: shown ? (current?.screen ?? (heardScreen.length ? heardScreen : null)) : reading ? heardScreen : null,
    /** True once the saved transcript of a finished job is here. */
    complete: Boolean(current),
    failure: done && !current ? failure : null,
    reload: () => setAttempt((n) => n + 1),
  };
}
