"use client";

import { useEffect, useState } from "react";
import { api, ApiFailure } from "@/lib/api";
import { upsert } from "@/lib/store";
import { useStore } from "../shared/useStore";

/** The job from the stream, fetched directly if it is older than the snapshot. */
export function useJob(id: string) {
  const job = useStore((s) => (s.hidden.has(id) ? undefined : s.jobs[id]));
  const ready = useStore((s) => s.ready);
  const [missing, setMissing] = useState(false);
  const absent = ready && !job;
  useEffect(() => {
    if (!absent) return;
    let live = true;
    let again: ReturnType<typeof setTimeout>;
    const ask = (wait: number) =>
      api.get(id).then(
        (found) => live && upsert(found),
        (cause) => {
          if (!live) return;
          const code = cause instanceof ApiFailure ? cause.error.code : "network";
          // Only a real no is final. A service that is away or starting is asked again.
          if (code !== "network" && code !== "internal") setMissing(true);
          else again = setTimeout(() => ask(Math.min(wait * 2, 4000)), wait);
        },
      );
    void ask(150);
    return () => {
      live = false;
      clearTimeout(again);
    };
  }, [id, absent]);
  return { job, missing: absent && missing };
}
