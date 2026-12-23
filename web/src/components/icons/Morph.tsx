"use client";

import { motion, useReducedMotion } from "motion/react";
import { spring } from "../ui/spring";

// Both shapes are two four-cornered halves, so one can flow into the other.
const PLAY = ["M9 6L14 9.2L14 14.8L9 18Z", "M14 9.2L18.5 12L18.5 12L14 14.8Z"];
const PAUSE = ["M8 6L10.5 6L10.5 18L8 18Z", "M13.5 6L16 6L16 18L13.5 18Z"];

const svg = {
  viewBox: "0 0 24 24",
  width: 20,
  height: 20,
  "aria-hidden": true,
  focusable: false,
  style: { flex: "none" },
} as const;

export function PlayPauseIcon({ playing }: { playing: boolean }) {
  const reduced = useReducedMotion();
  return (
    <svg {...svg} fill="currentColor" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round">
      {[0, 1].map((half) => (
        <motion.path
          key={half}
          initial={false}
          animate={{ d: (playing ? PAUSE : PLAY)[half] }}
          transition={reduced ? { duration: 0 } : spring.quick}
        />
      ))}
    </svg>
  );
}

/** The two sheets give way to a check that draws itself. */
export function CopyIcon({ done }: { done: boolean }) {
  return (
    <svg {...svg} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round">
      <g className={`transition-opacity duration-150 ${done ? "opacity-0" : "opacity-100"}`}>
        <rect x="9" y="9" width="11" height="11" rx="2.5" />
        <path d="M15 5.5A1.5 1.5 0 0 0 13.5 4h-7A2.5 2.5 0 0 0 4 6.5v7A1.5 1.5 0 0 0 5.5 15" />
      </g>
      <path
        d="m5 12.5 4.5 4.5L19 7.5"
        pathLength={1}
        strokeDasharray={1}
        className={`transition-[stroke-dashoffset,opacity] duration-300 ease-out motion-reduce:transition-opacity ${
          done ? "opacity-100 [stroke-dashoffset:0]" : "opacity-0 [stroke-dashoffset:1] motion-reduce:[stroke-dashoffset:0]"
        }`}
      />
    </svg>
  );
}
