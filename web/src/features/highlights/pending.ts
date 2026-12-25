// Removing a highlight waits out the undo, since the server cannot bring one back.
import { useSyncExternalStore } from "react";
import { api } from "@/lib/api";
import type { Highlight } from "@/lib/types";

/** Longer than the toast stays, unless it is held open by the pointer. */
const WAIT = 20_000;

const waiting = new Map<string, ReturnType<typeof setTimeout>>();
let gone: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

function hide(id: string, hidden: boolean) {
  const next = new Set(gone);
  if (hidden) next.add(id);
  else next.delete(id);
  gone = next;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Ids on their way out, to leave out of every list. */
export const useGone = () => useSyncExternalStore(subscribe, () => gone, () => gone);

let leaving = false;

/** Hides it now and removes it shortly. Returns the undo. */
export function removeLater(highlight: Highlight, fail: (cause: unknown) => void): () => void {
  const { id } = highlight;
  if (!leaving) {
    leaving = true;
    // Closing the page does not bring back what was removed. `keepalive` outlives it.
    addEventListener("pagehide", () => {
      for (const [waitingId, timer] of waiting) {
        clearTimeout(timer);
        void fetch(`/api/highlights/${encodeURIComponent(waitingId)}`, { method: "DELETE", headers: { "X-Insa": "1" }, keepalive: true });
      }
      waiting.clear();
    });
  }
  hide(id, true);
  waiting.set(
    id,
    setTimeout(() => {
      waiting.delete(id);
      api.removeHighlight(id).catch((cause) => {
        hide(id, false);
        fail(cause);
      });
    }, WAIT),
  );
  return () => {
    const timer = waiting.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      waiting.delete(id);
      hide(id, false);
      return;
    }
    // Already gone from the server: made again, as it was.
    const { jobId, lang, segment, start, endSegment, end, text, note } = highlight;
    api.addHighlight(jobId, { lang, segment, start, endSegment, end, text, note }).catch(fail);
  };
}
