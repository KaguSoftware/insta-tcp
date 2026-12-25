"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { Icon, type IconName } from "@/components/icons";
import { IconButton, spring, useToast } from "@/components/ui";
import { api } from "@/lib/api";
import { set, upsert } from "@/lib/store";
import type { Job } from "@/lib/types";
import { useDeleteMany, useFail, useManyActions } from "./actions";

/** Icon over word where it is narrow, a button in a row where it is not. */
function Action({ icon, label, danger, busy, disabled, onClick }: { icon: IconName; label: string; danger?: boolean; busy?: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-busy={busy || undefined}
      onClick={() => !busy && onClick()}
      className={`flex min-h-14 min-w-0 flex-col items-center justify-center gap-1 rounded-control px-0.5 text-center text-xs leading-tight font-medium transition-[transform,background-color,opacity] duration-100 enabled:hover:bg-fill enabled:active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40 aria-busy:cursor-progress aria-busy:opacity-60 @2xl:h-10 @2xl:min-h-0 @2xl:flex-row @2xl:gap-1.5 @2xl:bg-fill @2xl:px-2.5 @2xl:text-sm @2xl:whitespace-nowrap @2xl:enabled:hover:bg-[color-mix(in_oklab,var(--text)_6%,var(--fill))] pointer-coarse:@2xl:h-11 ${danger ? "text-danger" : ""}`}
    >
      <Icon name={icon} size={18} />
      {label}
    </button>
  );
}

function Actions({ jobs, onEnd }: { jobs: Job[]; onEnd: () => void }) {
  const { toast } = useToast();
  const fail = useFail();
  const many = useManyActions();
  const remove = useDeleteMany();
  const [busy, setBusy] = useState<"copy" | "export" | "used" | null>(null);
  const ids = jobs.map((job) => job.id);
  const empty = !jobs.length;
  const allUsed = !empty && jobs.every((job) => job.usedAt);

  const during = async (what: "copy" | "export" | "used", run: () => Promise<unknown>) => {
    setBusy(what);
    await run();
    setBusy(null);
  };

  const mark = async () => {
    try {
      upsert(...(await api.batch(ids, { action: "used", used: !allUsed })).jobs);
      toast({ title: `Marked ${ids.length} as ${allUsed ? "not used" : "used"}` });
    } catch (cause) {
      fail(cause);
    }
  };

  return (
    <div className="order-3 grid w-full grid-cols-5 gap-1 @2xl:order-2 @2xl:ml-auto @2xl:flex @2xl:w-auto @2xl:gap-1.5">
      <Action icon="folder" label="Move" disabled={empty} onClick={() => set({ folderPanel: { mode: "put", jobs, onDone: onEnd } })} />
      <Action icon="copy" label="Copy" disabled={empty} busy={busy === "copy"} onClick={() => void during("copy", () => many.copy({ ids }, ids.length))} />
      <Action icon="export" label="Export" disabled={empty} busy={busy === "export"} onClick={() => void during("export", () => many.save({ ids }))} />
      <Action icon="used" label={allUsed ? "Mark as not used" : "Mark as used"} disabled={empty} busy={busy === "used"} onClick={() => void during("used", mark)} />
      <Action
        icon="trash"
        label="Delete"
        danger
        disabled={empty}
        onClick={() => {
          remove(ids);
          onEnd();
          document.querySelector<HTMLElement>("[data-fallback]")?.focus({ preventScroll: true });
        }}
      />
    </div>
  );
}

/** Docked under the list, in space of its own. `jobs` are the selected ones, in the order shown. */
export function SelectionBar({ open, jobs, onEnd }: { open: boolean; jobs: Job[]; onEnd: () => void }) {
  const reduced = useReducedMotion();
  const bar = useRef<HTMLDivElement>(null);
  const away = reduced ? { opacity: 0 } : { y: "100%" };

  // Toasts stay above it, and what takes focus is scrolled clear of it.
  useEffect(() => {
    const node = bar.current;
    if (!open || !node) return;
    const root = document.documentElement.style;
    const size = new ResizeObserver(() => {
      root.setProperty("--dock", `${node.offsetHeight}px`);
      root.scrollPaddingBottom = `${node.offsetHeight}px`;
    });
    size.observe(node);
    return () => {
      size.disconnect();
      root.removeProperty("--dock");
      root.scrollPaddingBottom = "";
    };
  }, [open]);

  return (
    <AnimatePresence initial={false}>
      {open ? (
        // The outer box holds the place and clips; the inner one travels, so the page never grows.
        <motion.div
          key="selection"
          ref={bar}
          role="group"
          aria-label="Selection"
          data-selection-bar
          initial="away"
          animate="here"
          exit="away"
          variants={{ away: { boxShadow: "none" }, here: { boxShadow: "var(--lift)" } }}
          className="sticky bottom-0 z-40 overflow-clip"
        >
          <motion.div
            variants={{ away, here: { y: 0, opacity: 1 } }}
            transition={reduced ? { duration: 0.2 } : spring.settle}
            className="@container border-t border-line bg-surface pt-1.5 pr-[max(0.75rem,env(safe-area-inset-right))] pb-[max(0.5rem,env(safe-area-inset-bottom))] pl-[max(0.75rem,env(safe-area-inset-left))]"
          >
            <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-x-2 gap-y-1">
              {/* The page's own status line announces it. */}
              <p aria-hidden className="order-1 flex-1 pl-1 font-medium tabular-nums @2xl:flex-none">
                {jobs.length} selected
              </p>
              <IconButton className="order-2 @2xl:order-3" icon="close" label="Stop selecting" shortcut="Esc" onClick={onEnd} />
              <Actions jobs={jobs} onEnd={onEnd} />
            </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
