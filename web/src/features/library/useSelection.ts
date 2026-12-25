import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent } from "react";
import { allOf, kept, toggled, withRange } from "@/lib/selection";
import { matches, useMac } from "../shared/shortcuts";

const none: ReadonlySet<string> = new Set();

const entry = (target: EventTarget) => (target as Element).closest<HTMLElement>("li[data-item]")?.dataset.item;

/** The button that started it, on whichever line of the page is showing. */
const focusSelect = () =>
  [...document.querySelectorAll<HTMLElement>("[data-select]")].find((button) => button.checkVisibility())?.focus({ preventScroll: true });

/**
 * Selecting several. `order` is what the list shows, top to bottom; what leaves it leaves the
 * selection too, except while `waiting` for the list itself. It lasts as long as the page.
 */
export function useSelection(order: string[], waiting: boolean) {
  const mac = useMac() ?? false;
  const [state, setState] = useState<{ on: boolean; picked: ReadonlySet<string> }>({ on: false, picked: none });
  const anchor = useRef<string | null>(null);
  const picked = waiting ? state.picked : kept(state.picked, order);
  if (picked !== state.picked) setState({ ...state, picked });

  const latest = useRef(order);
  useEffect(() => {
    latest.current = order;
  });

  const pick = (id: string, range: boolean) => {
    const from = anchor.current;
    if (!range || from === null) anchor.current = id;
    setState((s) => ({ on: true, picked: range ? withRange(s.picked, order, from, id) : toggled(s.picked, id) }));
  };

  const end = () => {
    const held = document.activeElement?.closest("[data-selection-bar]");
    anchor.current = null;
    setState({ on: false, picked: none });
    if (held) focusSelect();
  };

  const { on } = state;
  useEffect(() => {
    if (!on) return;
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || (e.target as Element).closest?.("[role=dialog], [role=menu]")) return;
      if (e.key === "Escape") {
        e.preventDefault();
        anchor.current = null;
        const held = document.activeElement?.closest("[data-selection-bar]");
        setState({ on: false, picked: none });
        if (held) focusSelect();
      } else if (matches(e, "Ctrl A") && !(e.target as Element).closest?.("input, textarea")) {
        e.preventDefault();
        setState({ on: true, picked: allOf(latest.current) });
      }
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [on]);

  return {
    on,
    picked,
    end,
    toggle: () => (on ? end() : setState({ on: true, picked: none })),
    /** For the list around the entries: while selecting, or with Ctrl, a click picks and opens nothing. */
    list: {
      onClickCapture: (e: MouseEvent) => {
        const id = entry(e.target);
        if (!id || !(on || (mac ? e.metaKey : e.ctrlKey))) return;
        e.preventDefault();
        e.stopPropagation();
        pick(id, on && e.shiftKey);
      },
      onAuxClickCapture: (e: MouseEvent) => {
        if (on && entry(e.target)) e.preventDefault();
      },
      // Enter clicks the link by itself; Space does not.
      onKeyDown: (e: ReactKeyboardEvent) => {
        const id = entry(e.target);
        if (!on || !id || e.key !== " " || e.ctrlKey || e.metaKey || e.altKey) return;
        e.preventDefault();
        if (!e.repeat) pick(id, e.shiftKey);
      },
    },
  };
}
