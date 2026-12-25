import { useSyncExternalStore } from "react";
import { api } from "@/lib/api";
import { getState, observe, type State } from "@/lib/store";
import type { Stats } from "@/lib/types";

/** Undefined until the server has been asked, null when it could not say. */
let stats: Stats | null | undefined;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;
let asking: AbortController | null = null;
let stop: (() => void) | null = null;

/** Asks again, a moment later, so a delete reaches the server first and changes made together count once. */
export function refreshStats() {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    asking?.abort();
    const abort = (asking = new AbortController());
    let next: Stats | null = null;
    try {
      next = await api.stats(abort.signal);
    } catch {
      if (abort.signal.aborted) return;
    }
    stats = next;
    for (const listener of listeners) listener();
  }, 200);
}

/** What the totals depend on in a job: that it exists, where it is, and whether it is finished. */
const counted = (s: State) =>
  Object.values(s.jobs)
    .map((job) => `${job.id}:${job.folderId}:${job.status === "done"}`)
    .join();

function watch() {
  let last = counted(getState());
  if (getState().ready) refreshStats();
  return observe((next, before) => {
    let changed = next.folders !== before.folders || next.epoch !== before.epoch || next.hidden !== before.hidden || next.lost !== before.lost;
    if (next.jobs !== before.jobs) {
      const now = counted(next);
      changed ||= now !== last;
      last = now;
    }
    if (changed && next.ready) refreshStats();
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  stop ??= watch();
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    stop?.();
    stop = null;
  };
}

/** The server's totals, shared by the sidebar and the dashboard. */
export const useStats = () => useSyncExternalStore(subscribe, () => stats, () => undefined);
