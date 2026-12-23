"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { restorePlace, topPlace, type Place } from "../shared/place";

const behavior = (): ScrollBehavior => (matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth");

/** While words are arriving, stays at the bottom only if the reader is already there. */
export function useStayAtBottom(page: RefObject<HTMLElement | null>, on: boolean) {
  useEffect(() => {
    const node = page.current;
    if (!node || !on) return;
    let height = document.documentElement.scrollHeight;
    const grew = new ResizeObserver(() => {
      const next = document.documentElement.scrollHeight;
      if (next > height && scrollY + innerHeight >= height - 80) scrollTo({ top: next, behavior: "instant" });
      height = next;
    });
    grew.observe(node);
    return () => grew.disconnect();
  }, [page, on]);
}

const SCROLL_KEYS = ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"];
const OWN_ARROWS = "input, textarea, [role=slider], [role=menu], [role=radiogroup], [role=dialog]";

/** Keeps the spoken sentence in view until the reader scrolls for themselves. */
export function useFollow(follow: boolean, active: string | null, stop: () => void) {
  useEffect(() => {
    if (!follow || !active) return;
    const line = document.querySelector(`[data-s="${CSS.escape(active)}"]`);
    if (!line) return;
    const box = line.getBoundingClientRect();
    if (box.top < innerHeight * 0.15 || box.bottom > innerHeight * 0.7) {
      line.scrollIntoView({ block: "center", behavior: behavior() });
    }
  }, [follow, active]);

  useEffect(() => {
    if (!follow) return;
    const keys = (e: KeyboardEvent) => {
      if (!SCROLL_KEYS.includes(e.key)) return;
      // On a slider or in a menu these keys move something else.
      if ((e.target as Element).closest?.(OWN_ARROWS)) return;
      stop();
    };
    const bar = (e: PointerEvent) => {
      if ((e.target as Element).closest?.("[data-ui-page-scrollbar]")) stop();
    };
    addEventListener("wheel", stop, { passive: true });
    addEventListener("touchmove", stop, { passive: true });
    addEventListener("keydown", keys);
    addEventListener("pointerdown", bar);
    return () => {
      removeEventListener("wheel", stop);
      removeEventListener("touchmove", stop);
      removeEventListener("keydown", keys);
      removeEventListener("pointerdown", bar);
    };
  }, [follow, stop]);
}

const stored = (id: string) => `place:${id}`;

function load(id: string): Place | null {
  try {
    return JSON.parse(sessionStorage.getItem(stored(id)) ?? "null") as Place | null;
  } catch {
    return null;
  }
}

function save(id: string, place: Place | null) {
  try {
    if (place) sessionStorage.setItem(stored(id), JSON.stringify(place));
    else sessionStorage.removeItem(stored(id));
  } catch {
    // Storage is off: a reload starts at the top.
  }
}

/**
 * Keeps the reader's place across a reload and across a change of view. Call the
 * returned function just before changing `view`.
 */
export function usePlace(id: string, view: string, ready: boolean) {
  const held = useRef<Place | null>(null);
  const shown = useRef<string | null>(null);

  useEffect(() => {
    const before = history.scrollRestoration;
    history.scrollRestoration = "manual";
    return () => {
      history.scrollRestoration = before;
    };
  }, []);

  // Before paint, so the reader never sees the top first.
  useLayoutEffect(() => {
    if (!ready || shown.current === view) return;
    const place = shown.current === null ? load(id) : held.current;
    shown.current = view;
    held.current = null;
    if (place) restorePlace(place);
  }, [id, view, ready]);

  useEffect(() => {
    if (!ready) return;
    let frame = 0;
    const note = () => {
      frame = 0;
      save(id, topPlace());
    };
    const scrolled = () => {
      frame ||= requestAnimationFrame(note);
    };
    addEventListener("scroll", scrolled, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      removeEventListener("scroll", scrolled);
    };
  }, [id, ready]);

  return useCallback(() => {
    held.current = topPlace();
  }, []);
}
