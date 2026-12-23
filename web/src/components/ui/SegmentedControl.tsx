"use client";

import { useRef, type ComponentProps, type KeyboardEvent } from "react";
import { motion, useReducedMotion } from "motion/react";
import { Icon, type IconName } from "../icons";
import { cn } from "./cn";
import { spring } from "./spring";

export type Segment<T extends string> = { value: T; label: string; icon?: IconName };

type SegmentedControlProps<T extends string> = Omit<ComponentProps<"div">, "onChange"> & {
  label: string;
  options: Segment<T>[];
  value: T;
  onValueChange: (value: T) => void;
  /** "radio" picks a setting; "tabs" switches the view below. */
  semantics?: "radio" | "tabs";
  /** With tabs: the id of the panel each tab controls. */
  panelId?: (value: T) => string;
};

export function SegmentedControl<T extends string>({
  label,
  options,
  value,
  onValueChange,
  semantics = "radio",
  panelId,
  className,
  ...props
}: SegmentedControlProps<T>) {
  const reduced = useReducedMotion();
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const index = Math.max(0, options.findIndex((o) => o.value === value));
  const tabs = semantics === "tabs";

  const onKeyDown = (e: KeyboardEvent) => {
    const n = options.length;
    const next =
      e.key === "ArrowRight" || (!tabs && e.key === "ArrowDown") ? (index + 1) % n
      : e.key === "ArrowLeft" || (!tabs && e.key === "ArrowUp") ? (index - 1 + n) % n
      : e.key === "Home" ? 0
      : e.key === "End" ? n - 1
      : null;
    if (next === null) return;
    e.preventDefault();
    onValueChange(options[next].value);
    buttons.current[next]?.focus();
  };

  return (
    <div
      role={tabs ? "tablist" : "radiogroup"}
      aria-label={label}
      onKeyDown={onKeyDown}
      className={cn("inline-block max-w-full rounded-control bg-fill p-0.5", className)}
      {...props}
    >
      <div className="relative grid auto-cols-fr grid-flow-col">
        <motion.span
          aria-hidden
          className="absolute inset-y-0 left-0 rounded-[0.625rem] bg-surface shadow-[0_1px_3px_rgb(0_0_0/0.1)] dark:bg-[color-mix(in_oklab,var(--text)_14%,var(--fill))] dark:shadow-none"
          style={{ width: `${100 / options.length}%` }}
          initial={false}
          animate={{ x: `${index * 100}%` }}
          transition={reduced ? { duration: 0 } : spring.quick}
        />
        {options.map((option, i) => (
          <button
            key={option.value}
            ref={(node) => {
              buttons.current[i] = node;
            }}
            type="button"
            role={tabs ? "tab" : "radio"}
            aria-selected={tabs ? i === index : undefined}
            aria-checked={tabs ? undefined : i === index}
            aria-controls={tabs ? panelId?.(option.value) : undefined}
            tabIndex={i === index ? 0 : -1}
            onClick={() => onValueChange(option.value)}
            className={cn(
              "relative flex h-9 min-w-0 items-center justify-center gap-1.5 rounded-[0.625rem] px-3.5 text-sm font-medium transition-[transform,color] duration-100 active:scale-[0.97] pointer-coarse:h-10",
              i === index ? "text-text" : "text-muted hover:text-text",
            )}
          >
            {option.icon ? <Icon name={option.icon} size={18} /> : null}
            <span className="truncate">{option.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
