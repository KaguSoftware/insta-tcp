"use client";

import type { ReactElement, ReactNode } from "react";
import { Popover as P } from "radix-ui";
import { cn } from "./cn";
import { clearOfTitlebar } from "./titlebar";
import { useReturnFocus } from "./useReturnFocus";

type PopoverProps = {
  /** A button. It receives the trigger props and ref. */
  trigger?: ReactElement;
  /** Instead of a trigger: what the panel grows from when `open` is set from elsewhere. */
  anchor?: ReactElement;
  children: ReactNode;
  /** Accessible name of the panel. */
  label: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  side?: "top" | "bottom";
  align?: "start" | "center" | "end";
  className?: string;
};

export function Popover({ trigger, anchor, children, label, open, onOpenChange, side, align = "end", className }: PopoverProps) {
  const focus = useReturnFocus();
  return (
    <P.Root open={open} onOpenChange={onOpenChange}>
      {trigger ? <P.Trigger asChild>{trigger}</P.Trigger> : null}
      {anchor ? <P.Anchor asChild>{anchor}</P.Anchor> : null}
      <P.Portal>
        <P.Content
          aria-label={label}
          data-ui-surface
          side={side}
          align={align}
          sideOffset={8}
          collisionPadding={clearOfTitlebar(10)}
          // Focus the panel, so no control looks chosen until the keyboard moves.
          {...focus}
          className={cn(
            "ui-pop z-[58] w-64 max-w-[calc(100vw-1.25rem)] rounded-field bg-surface p-3 text-text shadow-lift outline-none focus-visible:outline-none [--ui-origin:var(--radix-popover-content-transform-origin)]",
            className,
          )}
        >
          {children}
        </P.Content>
      </P.Portal>
    </P.Root>
  );
}
