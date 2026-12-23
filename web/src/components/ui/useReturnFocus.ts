"use client";

import { useRef } from "react";

/**
 * Radix only returns focus to its own Trigger. This also covers dialogs opened
 * from state (a menu item, a plain button).
 */
export function useReturnFocus() {
  const opener = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus: (e: Event) => {
      let from = document.activeElement as HTMLElement | null;
      // A menu item is about to disappear; its menu's button is the real opener.
      const menu = from?.closest('[role="menu"]');
      if (menu) from = document.getElementById(menu.getAttribute("aria-labelledby") ?? "") ?? from;
      opener.current = from;
      // Land on the panel rather than the close button.
      e.preventDefault();
      (e.currentTarget as HTMLElement).focus();
    },
    onCloseAutoFocus: (e: Event) => {
      const el = opener.current;
      if (!el?.isConnected || el === document.body) return;
      e.preventDefault();
      el.focus();
    },
  };
}
