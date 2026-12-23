"use client";

import { useState, type ComponentProps } from "react";
import { Slider as S } from "radix-ui";
import { cn } from "./cn";

type SliderProps = Omit<
  ComponentProps<typeof S.Root>,
  "value" | "defaultValue" | "onValueChange" | "onValueCommit" | "children"
> & {
  label: string;
  value?: number;
  defaultValue?: number;
  onValueChange?: (value: number) => void;
  onValueCommit?: (value: number) => void;
  /** For audio: how far is loaded, in the same unit as `value`. */
  buffered?: number;
  /** Text for screen readers and the bubble shown while dragging. */
  formatValue?: (value: number) => string;
};

export function Slider({
  label,
  value,
  defaultValue = 0,
  onValueChange,
  onValueCommit,
  buffered,
  formatValue,
  min = 0,
  max = 100,
  className,
  ...props
}: SliderProps) {
  const [own, setOwn] = useState(defaultValue);
  const [dragging, setDragging] = useState(false);
  const current = value ?? own;
  const loaded = buffered === undefined ? 0 : Math.min(1, Math.max(0, (buffered - min) / (max - min || 1)));
  return (
    <S.Root
      min={min}
      max={max}
      value={[current]}
      onValueChange={([v]) => {
        setOwn(v);
        onValueChange?.(v);
      }}
      onValueCommit={([v]) => onValueCommit?.(v)}
      onPointerDown={() => setDragging(true)}
      onPointerUp={() => setDragging(false)}
      onPointerCancel={() => setDragging(false)}
      onLostPointerCapture={() => setDragging(false)}
      className={cn(
        "relative flex h-7 w-full cursor-pointer touch-none select-none items-center data-[disabled]:cursor-not-allowed data-[disabled]:opacity-40 pointer-coarse:h-11",
        className,
      )}
      {...props}
    >
      <S.Track className="relative h-1 grow overflow-hidden rounded-full bg-[color-mix(in_oklab,var(--muted)_22%,transparent)]">
        {buffered !== undefined ? (
          <span
            className="absolute inset-y-0 left-0 bg-[color-mix(in_oklab,var(--muted)_35%,transparent)]"
            style={{ width: `${loaded * 100}%` }}
          />
        ) : null}
        <S.Range className="absolute h-full bg-action" />
      </S.Track>
      <S.Thumb
        aria-label={label}
        aria-valuetext={formatValue?.(current)}
        className="relative block size-3 rounded-full bg-action transition-transform duration-150 hover:scale-135 active:scale-150"
      >
        {formatValue ? (
          <span
            aria-hidden
            className={cn(
              "pointer-events-none absolute bottom-full left-1/2 mb-2 -translate-x-1/2 rounded-chip bg-action px-2 py-0.5 text-xs whitespace-nowrap tabular-nums text-on-action transition-opacity duration-150 dark:bg-fill dark:text-text",
              dragging ? "opacity-100" : "opacity-0",
            )}
          >
            {formatValue(current)}
          </span>
        ) : null}
      </S.Thumb>
    </S.Root>
  );
}
