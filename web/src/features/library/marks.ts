import type { MenuItem } from "@/components/ui";
import { api } from "@/lib/api";
import { getState, set } from "@/lib/store";
import type { Job } from "@/lib/types";

type Marks = Pick<Job, "pinnedAt" | "usedAt" | "note">;

/**
 * Marks are not part of the transcript, so they are laid over whatever the job is by now.
 * One from a search or a fetched list is added, or its row would not change.
 */
const lay = (job: Job, marks: Partial<Marks>) => set((s) => ({ ...s, jobs: { ...s.jobs, [job.id]: { ...(s.jobs[job.id] ?? job), ...marks } } }));

/** Shown at once, and taken back if the server refuses. Throws what went wrong. */
export async function mark(job: Job, change: { pinned?: boolean; used?: boolean; note?: string | null }) {
  const { pinnedAt, usedAt, note } = getState().jobs[job.id] ?? job;
  const now = new Date().toISOString();
  lay(job, {
    ...(change.pinned === undefined ? {} : { pinnedAt: change.pinned ? now : null }),
    ...(change.used === undefined ? {} : { usedAt: change.used ? now : null }),
    ...(change.note === undefined ? {} : { note: change.note }),
  });
  try {
    const next = await api.mark(job.id, change);
    lay(job, { pinnedAt: next.pinnedAt, usedAt: next.usedAt, note: next.note });
  } catch (cause) {
    lay(job, { pinnedAt, usedAt, note });
    throw cause;
  }
}

/** `fail` shows what went wrong. */
export const pinItem = (job: Job, fail: (cause: unknown) => void): MenuItem => ({
  label: job.pinnedAt ? "Unpin" : "Pin",
  icon: "pin",
  onSelect: () => void mark(job, { pinned: !job.pinnedAt }).catch(fail),
});

export const usedItem = (job: Job, fail: (cause: unknown) => void): MenuItem => ({
  label: job.usedAt ? "Mark as not used" : "Mark as used",
  icon: "used",
  onSelect: () => void mark(job, { used: !job.usedAt }).catch(fail),
});
