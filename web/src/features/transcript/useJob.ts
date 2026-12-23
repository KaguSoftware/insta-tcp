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
    api.get(id).then(
      (found) => live && upsert(found),
      (cause) => live && cause instanceof ApiFailure && cause.error.code !== "network" && setMissing(true),
    );
    return () => {
      live = false;
    };
  }, [id, absent]);
  return { job, missing: absent && missing };
}
