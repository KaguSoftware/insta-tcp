"use client";

import { useEffect, useState } from "react";
import { api, toApiError } from "@/lib/api";
import { liveKey } from "@/lib/store";
import type { ApiError, Job, Segment, Transcript } from "@/lib/types";
import { useStore } from "../shared/useStore";

const none: readonly Segment[] = [];

/** Lines as they are heard, replaced by the saved transcript once there is one. */
export function useLines(id: string, job: Job | undefined) {
  const heard = useStore((s) => s.live[liveKey(id, "original")] ?? none);
  const [saved, setSaved] = useState<Transcript | null>(null);
  const [failure, setFailure] = useState<ApiError | null>(null);
  const [attempt, setAttempt] = useState(0);
  const done = job?.status === "done";
  const english = job?.translation === "done";

  useEffect(() => {
    if (!done) return;
    let live = true;
    api.transcript(id).then(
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
  }, [id, done, english, attempt]);

  const current = done ? saved : null;
  return {
    original: current?.original ?? heard,
    /** Only the finished translation: half of one would replace the whole text. */
    english: (english && current?.english) || none,
    /** True once the saved transcript of a finished job is here. */
    complete: Boolean(current),
    failure: done && !current ? failure : null,
    reload: () => setAttempt((n) => n + 1),
  };
}
