// Finished transcripts kept in the page, so opening one again shows its words at once.
import type { Job, Transcript } from "./types";

/** What a kept transcript is only true of. */
type Stamp = Pick<Job, "updatedAt" | "translation" | "screen">;
type Key = Stamp & Pick<Job, "id" | "status">;
/** What the store knows, as far as this cares. */
interface Known {
  jobs: Readonly<Record<string, Key>>;
  hidden: ReadonlySet<string>;
}

const same = (a: Stamp, b: Stamp) => a.updatedAt === b.updatedAt && a.translation === b.translation && a.screen === b.screen;

/** Roughly the characters it holds, a word's times counting like a few words. */
function sizeOf({ original, english, screen }: Transcript): number {
  let size = 0;
  for (const segments of [original, english ?? [], screen ?? []]) {
    for (const segment of segments) size += 64 + segment.text.length + segment.words.length * 32;
  }
  return size;
}

export function createTranscriptCache(fetch: (id: string) => Promise<Transcript>, { entries = 30, size = 4_000_000 } = {}) {
  // A Map keeps the order of insertion: the first is the one used longest ago.
  const held = new Map<string, Stamp & { value: Transcript; size: number }>();
  const pending = new Map<string, Stamp & { promise: Promise<Transcript> }>();
  let total = 0;

  const forget = (id: string) => {
    total -= held.get(id)?.size ?? 0;
    held.delete(id);
  };

  /** Also keeps an answer that is still on its way from being stored. */
  const drop = (id: string) => {
    forget(id);
    pending.delete(id);
  };

  const keep = (id: string, stamp: Stamp, value: Transcript) => {
    forget(id);
    const entry = { ...stamp, value, size: sizeOf(value) };
    held.set(id, entry);
    total += entry.size;
    for (const oldest of held.keys()) {
      if (held.size <= entries && total <= size) break;
      forget(oldest);
    }
  };

  const peek = (job: Key): Transcript | null => {
    const entry = held.get(job.id);
    if (!entry || job.status !== "done" || !same(entry, job)) return null;
    held.delete(job.id);
    held.set(job.id, entry);
    return entry.value;
  };

  /** The kept copy, the request already on its way, or a new one. */
  const load = (job: Key): Promise<Transcript> => {
    // Never kept: the words of an unfinished job are still changing.
    if (job.status !== "done") return fetch(job.id);
    const kept = peek(job);
    if (kept) return Promise.resolve(kept);
    const waiting = pending.get(job.id);
    if (waiting && same(waiting, job)) return waiting.promise;
    const stamp = { updatedAt: job.updatedAt, translation: job.translation, screen: job.screen };
    const promise: Promise<Transcript> = fetch(job.id).then(
      (value) => {
        if (pending.get(job.id)?.promise === promise) {
          pending.delete(job.id);
          keep(job.id, stamp, value);
        }
        return value;
      },
      (cause) => {
        if (pending.get(job.id)?.promise === promise) pending.delete(job.id);
        throw cause;
      },
    );
    pending.set(job.id, { ...stamp, promise });
    return promise;
  };

  /**
   * Drops what the latest news makes untrue. Every change to a job passes through the
   * store: retry, translate, delete, a removal and a new `updatedAt` alike.
   */
  const sync = (next: Known, before: Known) => {
    for (const id of new Set([...held.keys(), ...pending.keys()])) {
      const job = next.jobs[id];
      const stamp = held.get(id) ?? pending.get(id)!;
      if (next.hidden.has(id) || (job ? job.status !== "done" || !same(stamp, job) : id in before.jobs)) drop(id);
    }
  };

  return { peek, load, drop, sync };
}
