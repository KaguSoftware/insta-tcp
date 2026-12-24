"use client";

/** A whole row that turns something on or off. */
export function Switch({ on, busy, label, onChange }: { on: boolean; busy: boolean; label: string; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-busy={busy || undefined}
      onClick={() => !busy && onChange(!on)}
      className="flex min-h-11 w-full items-center justify-between gap-3 rounded-control text-left font-medium"
    >
      {label}
      <span aria-hidden className={`flex h-7 w-12 shrink-0 rounded-full p-1 transition-colors duration-200 ${on ? "bg-action" : "bg-fill"}`}>
        <span
          className={`size-5 rounded-full transition-transform duration-200 ease-out-soft motion-reduce:transition-none ${on ? "translate-x-5 bg-on-action" : "bg-muted"}`}
        />
      </span>
    </button>
  );
}
