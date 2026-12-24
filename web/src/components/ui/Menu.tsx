"use client";

import { useRef, type ReactElement } from "react";
import { DropdownMenu as M } from "radix-ui";
import { Icon, type IconName } from "../icons";
import { cn } from "./cn";
import { clearOfTitlebar } from "./titlebar";
import { Tooltip } from "./Tooltip";

export type MenuItem =
  | {
      label: string;
      icon?: IconName;
      shortcut?: string;
      danger?: boolean;
      /** The item opens a panel: leave focus to it instead of the trigger. */
      opens?: boolean;
      disabled?: boolean;
      onSelect?: () => void;
    }
  | "separator";

type MenuProps = {
  /** A button. It receives the trigger props and ref. */
  trigger: ReactElement;
  items: MenuItem[];
  align?: "start" | "center" | "end";
  className?: string;
  /** For a menu opened from elsewhere too, e.g. by a key. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Named here, because a tooltip around the trigger would swallow the menu's own props. */
  tooltip?: { content: string; shortcut?: string };
};

export function Menu({ trigger, items, align = "end", className, open, onOpenChange, tooltip }: MenuProps) {
  const handOver = useRef(false);
  return (
    <M.Root modal={false} open={open} onOpenChange={onOpenChange}>
      {tooltip ? (
        <Tooltip content={tooltip.content} shortcut={tooltip.shortcut}>
          <M.Trigger asChild>{trigger}</M.Trigger>
        </Tooltip>
      ) : (
        <M.Trigger asChild>{trigger}</M.Trigger>
      )}
      <M.Portal>
        <M.Content
          align={align}
          sideOffset={6}
          collisionPadding={clearOfTitlebar(10)}
          onCloseAutoFocus={(e) => {
            if (handOver.current) e.preventDefault();
            handOver.current = false;
          }}
          className={cn(
            "ui-pop z-[60] min-w-48 rounded-control bg-surface p-1.5 text-text shadow-lift [--ui-origin:var(--radix-dropdown-menu-content-transform-origin)]",
            className,
          )}
        >
          {items.map((item, i) =>
            item === "separator" ? (
              <M.Separator key={`s${i}`} className="mx-2.5 my-1.5 h-px bg-line" />
            ) : (
              <M.Item
                key={item.label}
                disabled={item.disabled}
                onSelect={() => {
                  handOver.current = Boolean(item.opens);
                  item.onSelect?.();
                }}
                className={cn(
                  "flex min-h-9 cursor-pointer select-none items-center gap-2.5 rounded-chip px-2.5 outline-none focus-visible:outline-none data-[disabled]:cursor-not-allowed data-[disabled]:opacity-40 data-[highlighted]:bg-fill pointer-coarse:min-h-11",
                  item.danger && "text-danger",
                )}
              >
                {item.icon ? <Icon name={item.icon} size={18} /> : null}
                <span className="flex-1">{item.label}</span>
                {item.shortcut ? <span className="ml-6 text-xs text-muted pointer-coarse:hidden">{item.shortcut}</span> : null}
              </M.Item>
            ),
          )}
        </M.Content>
      </M.Portal>
    </M.Root>
  );
}
