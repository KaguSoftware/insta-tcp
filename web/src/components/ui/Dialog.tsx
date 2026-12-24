"use client";

import type { ReactElement, ReactNode } from "react";
import { Dialog as D } from "radix-ui";
import { IconButton } from "./Button";
import { cn } from "./cn";
import { ScrollArea } from "./ScrollArea";
import { useReturnFocus } from "./useReturnFocus";

type DialogProps = {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Optional button that opens it; focus returns there on close. */
  trigger?: ReactElement;
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  className?: string;
};

export function Dialog({ open, onOpenChange, trigger, title, description, children, className }: DialogProps) {
  const focus = useReturnFocus();
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      {trigger ? <D.Trigger asChild>{trigger}</D.Trigger> : null}
      <D.Portal>
        <D.Overlay className="ui-fade fixed inset-0 z-[55] bg-scrim" />
        {/* The grid centres the panel, leaving transform free for the pop. */}
        <div className="pointer-events-none fixed inset-0 top-[var(--titlebar,0px)] z-[55] grid place-items-center p-4">
          <D.Content
            {...(description ? {} : { "aria-describedby": undefined })}
            data-ui-surface
            {...focus}
            onOpenAutoFocus={(e) => {
              // Grow from whatever opened it.
              // Not the page itself: a long one would put the origin far below the screen.
              const from = document.activeElement?.closest("button, a[href]")?.getBoundingClientRect();
              const panel = e.currentTarget as HTMLElement;
              if (from && from.width) {
                const box = panel.getBoundingClientRect();
                panel.style.transformOrigin = `${from.left + from.width / 2 - box.left}px ${from.top + from.height / 2 - box.top}px`;
              }
              focus.onOpenAutoFocus(e);
            }}
            className={cn(
              "ui-pop pointer-events-auto flex max-h-[calc(100dvh-var(--titlebar,0px)-2rem)] w-full max-w-md flex-col rounded-sheet bg-surface text-text shadow-lift outline-none focus-visible:outline-none",
              className,
            )}
          >
            <div className="flex items-start gap-3 px-6 pb-3 pt-5">
              <div className="min-w-0 flex-1">
                <D.Title className="text-lg font-[650] tracking-tight">{title}</D.Title>
                {description ? <D.Description className="mt-1.5 text-muted">{description}</D.Description> : null}
              </div>
              <D.Close asChild>
                <IconButton icon="close" label="Close" size="sm" className="-mr-2" />
              </D.Close>
            </div>
            {children ? (
              <ScrollArea scrollerProps={{ tabIndex: -1 }}>
                <div className="px-6 pb-2">{children}</div>
              </ScrollArea>
            ) : null}
          </D.Content>
        </div>
      </D.Portal>
    </D.Root>
  );
}
