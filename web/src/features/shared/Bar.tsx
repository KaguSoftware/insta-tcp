"use client";

import { useState } from "react";

/** A progress hairline. Going forward it glides; a run that starts over is shown where it is at once. */
export function Bar({ value, className = "" }: { value: number; className?: string }) {
  const [last, setLast] = useState({ value, back: false });
  if (last.value !== value) setLast({ value, back: value < last.value });
  const back = last.value === value ? last.back : value < last.value;
  return (
    <span aria-hidden className={`block h-0.5 overflow-hidden rounded-full bg-line ${className}`}>
      <span
        className={`block h-full origin-left bg-muted ${back ? "" : "transition-transform duration-300 motion-reduce:transition-none"}`}
        style={{ transform: `scaleX(${value})` }}
      />
    </span>
  );
}
