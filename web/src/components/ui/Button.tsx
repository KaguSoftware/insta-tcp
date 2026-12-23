"use client";

import type { ComponentProps, MouseEvent, ReactElement } from "react";
import { Icon, type IconName } from "../icons";
import { cn } from "./cn";
import { Loader } from "./Loader";
import { Tooltip, type TooltipProps } from "./Tooltip";

type ButtonVariant = "primary" | "secondary" | "quiet" | "danger";
type ButtonSize = "sm" | "md";

const base =
  "relative inline-flex shrink-0 cursor-pointer select-none items-center justify-center font-medium transition-[transform,background-color,color,opacity] duration-100 ease-out active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100 aria-busy:cursor-progress";

const hoverFill = "enabled:hover:bg-[color-mix(in_oklab,var(--text)_6%,var(--fill))]";

const variants: Record<ButtonVariant, string> = {
  primary: "bg-action text-on-action enabled:hover:opacity-85",
  secondary: cn("bg-fill text-text", hoverFill),
  quiet: "bg-transparent text-text enabled:hover:bg-fill aria-expanded:bg-fill",
  danger: cn("bg-fill text-danger", hoverFill),
};

type ButtonProps = ComponentProps<"button"> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** A name from the set, or a drawn icon of your own (one that animates). */
  icon?: IconName | ReactElement;
  /** Shows the loader over the label, so the width never changes. */
  loading?: boolean;
};

export function Button({
  variant = "secondary",
  size = "md",
  icon,
  loading = false,
  className,
  children,
  onClick,
  type = "button",
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      aria-busy={loading || undefined}
      aria-disabled={loading || undefined}
      onClick={(e: MouseEvent<HTMLButtonElement>) => {
        if (loading) e.preventDefault();
        else onClick?.(e);
      }}
      className={cn(
        base,
        variants[variant],
        size === "sm"
          ? "h-8 gap-1.5 rounded-chip px-3 text-sm pointer-coarse:h-11"
          : cn("h-10 gap-2 rounded-control text-base pointer-coarse:h-11", icon ? "pr-4 pl-3" : "px-4"),
        className,
      )}
      {...props}
    >
      <span className={cn("contents", loading && "[&>*]:opacity-0")}>
        {typeof icon === "string" ? <Icon name={icon} size={size === "sm" ? 18 : 20} /> : (icon ?? null)}
        <span className="whitespace-nowrap leading-none">{children}</span>
      </span>
      {loading ? (
        <span className="absolute inset-0 grid place-items-center">
          <Loader size="sm" label="Working" />
        </span>
      ) : null}
    </button>
  );
}

type IconButtonProps = Omit<ComponentProps<"button">, "children" | "aria-label"> & {
  icon: IconName | ReactElement;
  /** Accessible name and tooltip text. */
  label: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** @deprecated Ignored. */
  accent?: boolean;
  /** Extra hint in the tooltip. */
  hint?: React.ReactNode;
  /** Keys that do the same, shown in the tooltip. The caller listens for them. */
  shortcut?: string;
  tooltipSide?: TooltipProps["side"];
};

export function IconButton({
  icon,
  label,
  variant = "quiet",
  size = "md",
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  accent,
  hint,
  shortcut,
  tooltipSide,
  className,
  type = "button",
  ...props
}: IconButtonProps) {
  return (
    <Tooltip
      side={tooltipSide}
      shortcut={shortcut}
      content={
        <>
          {label}
          {hint}
        </>
      }
    >
      <button
        type={type}
        aria-label={label}
        aria-keyshortcuts={shortcut?.replace("Ctrl ", "Control+")}
        className={cn(
          base,
          variants[variant],
          "rounded-full p-0 pointer-coarse:size-11",
          size === "sm" ? "size-8" : "size-10",
          // With no word to brighten, an icon button gets a quiet disc on hover.
          variant === "quiet" && "enabled:hover:bg-fill aria-expanded:bg-fill",
          className,
        )}
        {...props}
      >
        {typeof icon === "string" ? <Icon name={icon} /> : icon}
      </button>
    </Tooltip>
  );
}
