"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";

/**
 * Every shortcut, defined once. The key handler, the tooltips, the menus and the
 * "Keyboard shortcuts" list all read from here.
 *
 *   useShortcut("copy", () => copy(), readable);      // listens while mounted
 *   <Button aria-keyshortcuts={ariaKeys("copy")} />   // says so to screen readers
 *   <Tooltip shortcut={keyLabel("copy")} />           // and to everyone else
 *
 * `repeat` lets a held key keep firing; one-shot actions leave it out. Keys are
 * written the Windows way; on a Mac Ctrl is Command, Alt is Option, and Delete
 * is also Backspace.
 */
export const SHORTCUTS = {
  search: { group: "Anywhere", label: "Search", keys: ["Ctrl K", "/"] },
  new: { group: "Anywhere", label: "New transcript", keys: ["N"] },
  // Works from inside fields, dialogs and the drawer it opens.
  sidebar: { group: "Anywhere", label: "Show or hide the sidebar", keys: ["Ctrl B"], everywhere: true },
  previous: { group: "Anywhere", label: "Previous transcript", keys: ["Alt ArrowUp"] },
  next: { group: "Anywhere", label: "Next transcript", keys: ["Alt ArrowDown"] },
  help: { group: "Anywhere", label: "This list", keys: ["?"] },
  close: { group: "Anywhere", label: "Close", keys: ["Escape"] },
  play: { group: "On a transcript", label: "Play or pause", keys: ["Space"] },
  back: { group: "On a transcript", label: "Back 5 seconds", keys: ["ArrowLeft"], repeat: true },
  forward: { group: "On a transcript", label: "Forward 5 seconds", keys: ["ArrowRight"], repeat: true },
  copy: { group: "On a transcript", label: "Copy", keys: ["C"] },
  export: { group: "On a transcript", label: "Export", keys: ["E"] },
  times: { group: "On a transcript", label: "Show times", keys: ["T"] },
  language: { group: "On a transcript", label: "Original or English", keys: ["O"] },
  follow: { group: "On a transcript", label: "Follow along", keys: ["F"] },
  highlight: { group: "On a transcript", label: "Highlight the selection", keys: ["H"] },
  delete: { group: "On a transcript", label: "Delete, with undo", keys: ["Delete"] },
  // Lists move focus themselves; these are here to be listed.
  rowUp: { group: "In a list of transcripts", label: "Move up", keys: ["ArrowUp"], repeat: true },
  rowDown: { group: "In a list of transcripts", label: "Move down", keys: ["ArrowDown"], repeat: true },
  rowOpen: { group: "In a list of transcripts", label: "Open", keys: ["Enter"] },
  rowPick: { group: "While selecting several", label: "Select or deselect", keys: ["Space"] },
  pickAll: { group: "While selecting several", label: "Select all", keys: ["Ctrl A"] },
  pickDone: { group: "While selecting several", label: "Stop selecting", keys: ["Escape"] },
} as const satisfies Record<string, { group: string; label: string; keys: readonly string[]; repeat?: boolean; everywhere?: boolean }>;

type ShortcutName = keyof typeof SHORTCUTS;

/** Whether a platform string (navigator.platform and the like) is Apple's. */
export const isApple = (platform: string) => /mac|iphone|ipad|ipod/i.test(platform);

function onMac(): boolean {
  if (typeof navigator === "undefined") return false;
  const hints = (navigator as { userAgentData?: { platform?: string } }).userAgentData;
  return isApple(hints?.platform || navigator.platform || "");
}

const never = () => () => {};

/**
 * For anything drawn while the page hydrates: null until the system is known, so
 * a label appears once, already right, instead of changing.
 */
export const useMac = () => useSyncExternalStore<boolean | null>(never, onMac, () => null);

const SHOWN: Record<string, string> = {
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Escape: "Esc",
};
const APPLE: Record<string, string> = { Ctrl: "⌘", Alt: "⌥", Delete: "⌫" };

/** One combination as people read it: "Ctrl K" and "Alt ↑", or "⌘K" and "⌥↑". */
export const showKeys = (combo: string, mac = onMac()) =>
  combo
    .split(" ")
    .map((key) => (mac ? APPLE[key] : undefined) ?? SHOWN[key] ?? key)
    .join(mac ? "" : " ");

export const keyLabel = (name: ShortcutName, mac = onMac()) => showKeys(SHORTCUTS[name].keys[0], mac);

export const ariaKeys = (name: ShortcutName, mac = onMac()) =>
  SHORTCUTS[name].keys
    .map((combo) => combo.replace("Ctrl ", mac ? "Meta+" : "Control+").replace("Alt ", "Alt+"))
    .join(" ");

export function matches(e: KeyboardEvent, combo: string, mac = onMac()): boolean {
  const parts = combo.split(" ");
  const key = parts.pop()!;
  const command = parts.includes("Ctrl");
  const alt = parts.includes("Alt");
  if ((mac ? e.metaKey : e.ctrlKey) !== command || (mac ? e.ctrlKey : e.metaKey) || e.altKey !== alt) return false;
  let pressed = e.key === " " ? "Space" : e.key;
  // Option types a different character on a Mac, and a layout without Latin letters
  // (Persian, say) still has Ctrl K where it always was: go by the physical key.
  if (/^Key[A-Z]$/.test(e.code) && (alt || (command && !/^[a-z]$/i.test(pressed)))) pressed = e.code.slice(3);
  else if (alt && e.code) pressed = e.code;
  if (mac && key === "Delete" && pressed === "Backspace") pressed = "Delete";
  // Punctuation sits on different keys, with or without Shift, from layout to layout.
  if (/^[^A-Za-z0-9]$/.test(key)) return pressed === key;
  return !e.shiftKey && pressed.toLowerCase() === key.toLowerCase();
}

/** Whether something under the key press wants it for itself. */
function taken(e: KeyboardEvent, combo: string): boolean {
  const at = e.target instanceof Element ? e.target : null;
  if (!at) return false;
  if (at.closest("[role=menu], [role=dialog], [role=alertdialog], [role=listbox]")) return true;
  // Ctrl combinations still work from a text field, and Alt ones from an empty one; a bare key is typing.
  const empty = combo.startsWith("Alt ") && (at as HTMLInputElement).value === "";
  if (!combo.startsWith("Ctrl ") && !empty && at.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])")) return true;
  if ((combo === "Space" || combo === "Enter") && at.closest("button, a[href], summary, [role=button], [role=switch]")) return true;
  if (combo.startsWith("Arrow") && at.closest("[role=slider], [role=radiogroup], [role=tablist], input, textarea")) return true;
  return false;
}

type Handler = (e: KeyboardEvent) => void | boolean;
const handlers = new Map<ShortcutName, Handler[]>();

function onKey(e: KeyboardEvent) {
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
  for (const [name, list] of handlers) {
    const shortcut: { keys: readonly string[]; repeat?: boolean; everywhere?: boolean } = SHORTCUTS[name];
    const combo = shortcut.keys.find((keys) => matches(e, keys));
    if (!combo) continue;
    if (!shortcut.everywhere && taken(e, combo)) {
      // Not ours here, but the browser's own Ctrl K would be worse than nothing.
      if (combo.startsWith("Ctrl ")) e.preventDefault();
      continue;
    }
    if (e.repeat && !shortcut.repeat) {
      e.preventDefault();
      return;
    }
    // The newest listener wins. Returning false leaves the key alone.
    if (list.at(-1)!(e) !== false) e.preventDefault();
    return;
  }
}

/** Runs `handler` for a shortcut while the component is mounted and `enabled`. */
export function useShortcut(name: ShortcutName, handler: Handler, enabled = true) {
  const latest = useRef(handler);
  useEffect(() => {
    latest.current = handler;
  });
  useEffect(() => {
    if (!enabled) return;
    const run: Handler = (e) => latest.current(e);
    if (!handlers.size) addEventListener("keydown", onKey);
    handlers.set(name, [...(handlers.get(name) ?? []), run]);
    return () => {
      const left = handlers.get(name)!.filter((h) => h !== run);
      if (left.length) handlers.set(name, left);
      else handlers.delete(name);
      if (!handlers.size) removeEventListener("keydown", onKey);
    };
  }, [name, enabled]);
}
