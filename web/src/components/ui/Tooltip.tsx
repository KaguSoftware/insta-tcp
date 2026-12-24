"use client";

import { createContext, useContext, type ReactElement, type ReactNode } from "react";
import { Tooltip as T } from "radix-ui";
import { cn } from "./cn";
import { clearOfTitlebar } from "./titlebar";

const HasProvider = createContext(false);

/** Optional. Wrap the app once so moving between tooltips skips the delay. */
export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    <T.Provider delayDuration={350} skipDelayDuration={400}>
      <HasProvider.Provider value>{children}</HasProvider.Provider>
    </T.Provider>
  );
}

export type TooltipProps = {
  content: ReactNode;
  /** Keys that do the same, e.g. "Ctrl K" or "C". Shown quietly after the content. */
  shortcut?: string;
  /** One focusable element that accepts a ref. */
  children: ReactElement;
  side?: "top" | "right" | "bottom" | "left";
  className?: string;
};

export function Tooltip({ content, shortcut, children, side = "top", className }: TooltipProps) {
  const provided = useContext(HasProvider);
  const tip = (
    <T.Root>
      <T.Trigger
        asChild
        // Focus that returns after a menu or dialog closes by pointer stays quiet.
        onFocus={(e) => {
          if (!e.currentTarget.matches(":focus-visible")) e.preventDefault();
        }}
      >
        {children}
      </T.Trigger>
      <T.Portal>
        <T.Content
          side={side}
          sideOffset={6}
          collisionPadding={clearOfTitlebar(8)}
          className={cn(
            "ui-pop z-[70] flex items-center gap-2 rounded-chip bg-action px-2.5 py-1 text-xs text-on-action dark:bg-fill dark:text-text [--ui-origin:var(--radix-tooltip-content-transform-origin)]",
            className,
          )}
        >
          {content}
          {shortcut ? <span className="opacity-60">{shortcut}</span> : null}
        </T.Content>
      </T.Portal>
    </T.Root>
  );
  return provided ? tip : <TooltipProvider>{tip}</TooltipProvider>;
}
