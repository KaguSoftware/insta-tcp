"use client";

import "./mascot.css";
import { useGaze } from "./useGaze";

export type MascotState = "idle" | "fetching" | "listening" | "done" | "error" | "asleep";

interface MascotProps {
  state?: MascotState;
  /** Width in px. The box is 120:92 and the cat's feet touch its bottom edge. */
  size?: number;
  /** Looks down towards the field it sits on. */
  attentive?: boolean;
  /** "hang" drops below the box, for sitting on an edge. "up" stays inside it. */
  tail?: "hang" | "up";
  className?: string;
  /** Only when the cat says something the text around it does not. */
  label?: string;
}

const TAILS = {
  hang: "M103 86C112 86 113 92 111.5 98C110.2 103.5 113 106 116 105",
  up: "M104 86C117 85 119 71 113 64C109.5 60 111 55 115 55",
};

export function Mascot({
  state = "idle",
  size = 120,
  attentive = false,
  tail = "hang",
  className = "",
  label,
}: MascotProps) {
  const gaze = useGaze();
  return (
    <svg
      ref={gaze}
      viewBox="0 0 120 92"
      width={size}
      height={(size * 92) / 120}
      className={`cat ${className}`}
      data-state={state}
      data-attentive={attentive || undefined}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <g className="cat-body" fill="var(--mascot)">
        <path className="cat-tail" d={TAILS[tail]} fill="none" stroke="var(--mascot)" strokeWidth="7.5" strokeLinecap="round" />
        <path className="cat-ear cat-ear-l" d="M13 50C13.5 43 14.2 37 15 32C16 26 21 25 25 29L42 45Z" />
        <path className="cat-ear cat-ear-r" d="M87 50C86.3 43 85.3 37 84.3 32C83.2 26 78 25 74 29L57 45Z" />
        <path d="M22 92C14 92 12 84 12 72C12 62 12.5 52 13.4 45C25 37.5 74 37.5 85.8 45C86.6 48 87.2 50 88 52C104 55 112 67 112 80C112 88 107 92 99 92Z" />
        <g className="cat-look">
          <g className="cat-gaze">
            <g className="cat-lid cat-open" fill="var(--mascot-eye)">
              <ellipse cx="37" cy="60" rx="4.3" ry="6.4" />
              <ellipse cx="61" cy="60" rx={state === "error" ? 3.2 : 4.3} ry={state === "error" ? 3.6 : 6.4} />
            </g>
          </g>
          <g fill="none" stroke="var(--mascot-eye)" strokeWidth="3.6" strokeLinecap="round">
            <path className="cat-shut" d="M32 60q5 4 10 0M56 60q5 4 10 0" />
            <path className="cat-glad" d="M32 62q5-8 10 0M56 62q5-8 10 0" />
          </g>
        </g>
      </g>
    </svg>
  );
}
