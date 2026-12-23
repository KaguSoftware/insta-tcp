"use client";

import { useRef, useState, type ComponentProps, type Ref } from "react";
import { Icon } from "../icons";
import { cn } from "./cn";

const input = "h-full w-full min-w-0 bg-transparent text-base outline-none focus-visible:outline-none";

type SearchFieldProps = Omit<ComponentProps<"input">, "value" | "defaultValue" | "onChange" | "type"> & {
  label: string;
  value?: string;
  onValueChange?: (value: string) => void;
  ref?: Ref<HTMLInputElement>;
  /** e.g. "Ctrl K", shown while the box is empty. The caller listens for it. */
  shortcut?: string;
};

/** A search box with its own clear button. Escape clears too. */
export function SearchField({ label, value, onValueChange, className, ref, shortcut, onKeyDown, ...props }: SearchFieldProps) {
  const [own, setOwn] = useState("");
  const inner = useRef<HTMLInputElement | null>(null);
  const current = value ?? own;
  const set = (next: string) => {
    setOwn(next);
    onValueChange?.(next);
  };
  return (
    <div
      className={cn(
        "flex h-10 shrink-0 items-center gap-2.5 rounded-control bg-fill pr-1 pl-3 text-text pointer-coarse:h-11",
        "has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-focus",
        className,
      )}
    >
      <Icon name="search" className="text-muted" />
      <input
        ref={(node) => {
          inner.current = node;
          if (typeof ref === "function") ref(node);
          else if (ref) ref.current = node;
        }}
        type="search"
        aria-label={label}
        aria-keyshortcuts={shortcut?.replace("Ctrl ", "Control+")}
        value={current}
        onChange={(e) => set(e.target.value)}
        onKeyDown={(e) => {
          onKeyDown?.(e);
          if (e.key === "Escape" && current) {
            e.preventDefault();
            set("");
          }
        }}
        className={input}
        {...props}
      />
      {/* The hint and the clear button share one cell, so typing moves nothing. */}
      <span className="grid shrink-0 place-items-center">
        {shortcut && !current ? (
          <span aria-hidden className="col-start-1 row-start-1 px-1.5 text-xs whitespace-nowrap text-muted pointer-coarse:hidden">
            {shortcut}
          </span>
        ) : null}
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => {
            set("");
            inner.current?.focus();
          }}
          className={cn(
            "col-start-1 row-start-1 grid size-8 place-items-center rounded-full text-muted transition-transform duration-100 hover:text-text active:scale-[0.97] pointer-coarse:size-11",
            !current && "invisible",
          )}
        >
          <Icon name="close" size={18} />
        </button>
      </span>
    </div>
  );
}
