"use client";

import type { ComponentProps } from "react";
import { cn } from "./cn";

type StepperProps = Omit<ComponentProps<"div">, "onChange"> & {
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  labels: {
    /** Names the group, e.g. "Text size". */
    name: string;
    decrease: string;
    increase: string;
    /** Spoken after a change. Defaults to "3 of 5". */
    value?: (value: number) => string;
  };
};

/** Small A, where you are, large A. */
export function Stepper({ value, min, max, onChange, labels, className, ...props }: StepperProps) {
  const steps = Array.from({ length: max - min + 1 }, (_, i) => min + i);
  const button = (to: number, label: string, size: string) => {
    const off = to < min || to > max;
    return (
      <button
        type="button"
        aria-label={label}
        // aria-disabled keeps focus on the button when it reaches an end.
        aria-disabled={off || undefined}
        onClick={() => !off && onChange(to)}
        className={cn(
          "grid h-10 w-14 shrink-0 place-items-center rounded-control bg-fill font-read leading-none transition-[transform,opacity] duration-100 active:scale-[0.97] aria-disabled:cursor-default aria-disabled:opacity-35 aria-disabled:active:scale-100 pointer-coarse:h-11",
          size,
        )}
      >
        A
      </button>
    );
  };
  return (
    <div role="group" aria-label={labels.name} className={cn("flex items-center justify-between gap-3", className)} {...props}>
      {button(value - 1, labels.decrease, "text-sm")}
      <span aria-hidden className="flex items-center gap-1.5">
        {steps.map((step) => (
          <span key={step} className={cn("size-1 rounded-full", step === value ? "bg-text" : "bg-muted opacity-40")} />
        ))}
      </span>
      {button(value + 1, labels.increase, "text-xl")}
      <span aria-live="polite" className="sr-only">
        {labels.value ? labels.value(value) : `${value - min + 1} of ${steps.length}`}
      </span>
    </div>
  );
}
