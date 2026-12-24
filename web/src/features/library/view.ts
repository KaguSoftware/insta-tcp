import { useSyncExternalStore } from "react";

/** How History shows its transcripts. Remembered. */
export type View = "list" | "grid";

const KEY = "history-view";
const listeners = new Set<() => void>();
let chosen: View | null = null;

function current(): View {
  if (chosen) return chosen;
  try {
    chosen = localStorage.getItem(KEY) === "grid" ? "grid" : "list";
  } catch {
    chosen = "list";
  }
  return chosen;
}

export function setView(view: View) {
  chosen = view;
  try {
    localStorage.setItem(KEY, view);
  } catch {
    // Private mode: the choice lasts until reload.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Null while the page hydrates, before the saved choice can be read. */
export const useView = () => useSyncExternalStore<View | null>(subscribe, current, () => null);
