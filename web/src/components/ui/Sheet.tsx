"use client";

import { useCallback, useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { animate, motion, useMotionValue, useReducedMotion, useTransform } from "motion/react";
import { Dialog as D } from "radix-ui";
import { IconButton } from "./Button";
import { cn } from "./cn";
import { ScrollArea } from "./ScrollArea";
import { spring } from "./spring";
import { useReturnFocus } from "./useReturnFocus";

/** Where a flick would come to rest, as scroll deceleration would carry it. */
const project = (velocity: number, rate = 0.998) => ((velocity / 1000) * rate) / (1 - rate);
const rubberband = (over: number, size: number, k = 0.55) => (over * size * k) / (size + k * over);

type SheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  children: ReactNode;
  className?: string;
  /** Where it comes from: a bottom sheet, or a drawer from the left. */
  side?: "bottom" | "left";
  /** Children get the whole body, with no padding and no scroller of its own. */
  flush?: boolean;
};

export function Sheet({ open, onOpenChange, title, description, children, className, side = "bottom", flush = false }: SheetProps) {
  const left = side === "left";
  const focus = useReturnFocus();
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);

  const reduced = useReducedMotion();
  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  /** The panel's extent along the axis it moves on. */
  const extent = useRef(600);
  /** Distance from the resting place; positive is on the way out. */
  const y = useMotionValue(0);
  const x = useTransform(() => -y.get());
  const fade = useMotionValue(0);
  const scrim = useTransform(() => {
    const travelled = Math.min(1, Math.max(0, y.get() / extent.current));
    return reduced ? fade.get() : 1 - travelled;
  });
  const velocity = useRef(0);
  const drag = useRef<{ id: number; offset: number; points: [number, number][] } | null>(null);

  const measure = useCallback(
    (node: HTMLDivElement | null) => {
      if (node) {
        extent.current = left ? node.offsetWidth : node.offsetHeight;
        // Start off screen before the first paint.
        y.set(window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : extent.current);
      }
      setPanel(node);
    },
    [y, left],
  );

  // Always animates from wherever the sheet is now, so it can be reversed.
  useEffect(() => {
    if (!panel || drag.current) return;
    extent.current = left ? panel.offsetWidth : panel.offsetHeight;
    const done = () => {
      if (!open) setMounted(false);
    };
    if (reduced) {
      y.set(0);
      const run = animate(fade, open ? 1 : 0, { duration: 0.2, onComplete: done });
      return () => run.stop();
    }
    fade.set(1);
    const run = animate(y, open ? 0 : extent.current, {
      ...spring.settle,
      velocity: velocity.current,
      onComplete: done,
    });
    velocity.current = 0;
    return () => run.stop();
  }, [open, panel, reduced, y, fade, left]);

  const along = (e: PointerEvent) => (left ? -e.clientX : e.clientY);
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current || e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    y.stop(); // grab it mid-flight
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, offset: along(e) - y.get(), points: [[e.timeStamp, along(e)]] };
  };
  const onPointerMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const raw = along(e) - d.offset;
    y.set(raw >= 0 ? raw : -rubberband(-raw, extent.current));
    d.points = [...d.points.filter(([t]) => e.timeStamp - t < 100), [e.timeStamp, along(e)]];
  };
  const onPointerUp = (e: PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    const recent = d.points.filter(([t]) => e.timeStamp - t < 100);
    const [t0, y0] = recent[0] ?? [e.timeStamp, along(e)];
    const v = e.timeStamp > t0 ? ((along(e) - y0) / (e.timeStamp - t0)) * 1000 : 0;
    const close = e.type !== "pointercancel" && y.get() + project(v) > extent.current / 2;
    velocity.current = v;
    if (close === !open) {
      // Target unchanged, so the effect will not run: settle from here.
      animate(y, close ? extent.current : 0, {
        ...spring.settle,
        velocity: v,
        onComplete: () => close && setMounted(false),
      });
    }
    onOpenChange(!close);
  };

  return (
    <D.Root open={mounted} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay asChild>
          <motion.div style={{ opacity: scrim }} className="fixed inset-0 z-[55] bg-scrim" />
        </D.Overlay>
        <D.Content
          asChild
          {...(description ? {} : { "aria-describedby": undefined })}
          {...focus}
        >
          <motion.div
            data-ui-surface
            ref={measure}
            style={{ x: left ? x : 0, y: left ? 0 : y, opacity: reduced ? fade : 1 }}
            className={cn(
              "fixed z-[55] flex flex-col bg-surface text-text shadow-lift outline-none focus-visible:outline-none",
              // Surface past the edge, so pulling further never shows a gap.
              "after:absolute after:bg-surface",
              left
                ? "inset-y-0 left-0 w-[min(20rem,calc(100vw-3rem))] pl-[env(safe-area-inset-left)] after:inset-y-0 after:right-full after:w-48"
                : "inset-x-0 bottom-0 mx-auto max-h-[min(85dvh,calc(100dvh-var(--titlebar,0px)-1rem))] w-full max-w-xl rounded-t-sheet after:inset-x-0 after:top-full after:h-48",
              className,
            )}
          >
            <div
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              className={cn(
                "shrink-0 cursor-grab select-none px-5 pb-3 active:cursor-grabbing",
                left ? "touch-pan-y pt-[max(0.75rem,env(safe-area-inset-top),var(--titlebar,0px))]" : "touch-none pt-2.5",
              )}
            >
              {left ? null : <span aria-hidden className="mx-auto mb-2 block h-1 w-9 rounded-full bg-muted opacity-35" />}
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1 pt-1.5">
                  <D.Title className="text-lg font-[650] tracking-tight">{title}</D.Title>
                  {description ? <D.Description className="mt-1 text-sm text-muted">{description}</D.Description> : null}
                </div>
                <IconButton icon="close" label="Close" size="sm" onClick={() => onOpenChange(false)} />
              </div>
            </div>
            {flush ? (
              <div className="flex min-h-0 flex-1 flex-col pb-[env(safe-area-inset-bottom)]">{children}</div>
            ) : (
              <ScrollArea scrollerProps={{ tabIndex: -1 }}>
                <div className="px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))]">{children}</div>
              </ScrollArea>
            )}
          </motion.div>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
