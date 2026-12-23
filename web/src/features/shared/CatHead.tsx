"use client";

import { useGaze } from "@/components/mascot/useGaze";

/** The brand mark, a cat's head that is also a speech bubble, in the theme's own colours. Drawn in branding/build.py. */
export function CatHead({ size = 28 }: { size?: number }) {
  const gaze = useGaze();
  return (
    <svg ref={gaze} viewBox="0 0 64 64" width={size} height={size} aria-hidden className="shrink-0">
      <path
        fill="var(--mascot)"
        d="M14 53C6 53 4 46 4 37C4 28 4.5 19 6 10C7 3 13 2 17 6L27 15C30 14.3 34 14.3 37 15L47 6C51 2 57 3 58 10C59.5 19 60 28 60 37C60 46 58 53 50 53H31C27.5 58 22.5 61.5 16.5 62.4C14.6 62.7 13.9 60.8 15.1 59.6C17 57.7 18 55.6 18.2 53Z"
      />
      <g className="cat-gaze" fill="var(--mascot-eye)">
        <ellipse cx="21" cy="33" rx="4.8" ry="7.2" />
        <ellipse cx="43" cy="33" rx="4.8" ry="7.2" />
      </g>
    </svg>
  );
}
