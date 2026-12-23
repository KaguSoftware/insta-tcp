"use client";

import { useEffect, useRef } from "react";

import "./gaze.css";

const cats = new Set<SVGSVGElement>();
/** Close to the cat the eyes move with the pointer; far away they are as far as they go. */
const REACH = 160;
let pointer: { x: number; y: number } | null = null;
let frame = 0;

function look() {
  frame = 0;
  // Read every position first, so that one cat's change does not cost the next a layout.
  const boxes = [...cats].map((cat) => [cat, cat.getBoundingClientRect()] as const);
  for (const [cat, box] of boxes) {
    if (!pointer || !box.width) {
      cat.removeAttribute("data-gaze");
      cat.style.removeProperty("--gaze-x");
      cat.style.removeProperty("--gaze-y");
      continue;
    }
    const x = pointer.x - (box.left + box.width / 2);
    const y = pointer.y - (box.top + box.height / 2);
    const far = Math.hypot(x, y) + REACH;
    cat.setAttribute("data-gaze", "");
    cat.style.setProperty("--gaze-x", (x / far).toFixed(3));
    cat.style.setProperty("--gaze-y", (y / far).toFixed(3));
  }
}

function schedule() {
  frame ||= requestAnimationFrame(look);
}

function move(event: PointerEvent) {
  if (event.pointerType === "touch") return;
  pointer = { x: event.clientX, y: event.clientY };
  schedule();
}

function leave(event: PointerEvent) {
  // A lifting finger "leaves" too, and must not move eyes that a mouse left looking somewhere.
  if (event.pointerType === "touch") return;
  pointer = null;
  schedule();
}

/** Makes the eyes in a `cat-gaze` group follow the mouse. One listener serves every cat. */
export function useGaze() {
  const ref = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const cat = ref.current;
    if (!cat) return;
    if (!cats.size) {
      window.addEventListener("pointermove", move, { passive: true });
      document.documentElement.addEventListener("pointerleave", leave);
    }
    cats.add(cat);
    // A cat that arrives while the mouse rests looks at it straight away.
    if (pointer) schedule();
    return () => {
      cats.delete(cat);
      if (cats.size) return;
      window.removeEventListener("pointermove", move);
      document.documentElement.removeEventListener("pointerleave", leave);
      cancelAnimationFrame(frame);
      frame = 0;
      pointer = null;
    };
  }, []);
  return ref;
}
