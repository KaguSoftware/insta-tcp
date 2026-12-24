"use client";

import { useId } from "react";

/** A whole row that turns something on or off, with one quiet line under the name if it needs one. */
export function Switch({ on, busy, label, hint, onChange }: { on: boolean; busy: boolean; label: string; hint?: string; onChange: (on: boolean) => void }) {
  const id = useId();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-busy={busy || undefined}
      aria-labelledby={hint ? `${id}-name` : undefined}
      aria-describedby={hint ? `${id}-hint` : undefined}
      onClick={() => !busy && onChange(!on)}
      className="flex min-h-11 w-full items-center justify-between gap-3 rounded-control text-left font-medium"
    >
      {hint ? (
        <span className="min-w-0">
          <span id={`${id}-name`} className="block">
            {label}
          </span>
          <span id={`${id}-hint`} className="block text-sm font-normal text-muted">
            {hint}
          </span>
        </span>
      ) : (
        label
      )}
      <span aria-hidden className={`flex h-7 w-12 shrink-0 rounded-full p-1 transition-colors duration-200 ${on ? "bg-action" : "bg-fill"}`}>
        <span
          className={`size-5 rounded-full transition-transform duration-200 ease-out-soft motion-reduce:transition-none ${on ? "translate-x-5 bg-on-action" : "bg-muted"}`}
        />
      </span>
    </button>
  );
}
