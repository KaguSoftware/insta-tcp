"use client";

import { useEffect, useImperativeHandle, useRef, type ComponentProps, type PointerEvent, type RefObject } from "react";
import { cn } from "./cn";

const MIN_THUMB = 36;

/**
 * A drawn thumb over a natively scrolling element: physics, keyboard and touch
 * stay the browser's. Positions are written straight to the DOM, never state.
 */
function Scrollbar({
  scroller,
  page = false,
}: {
  scroller?: RefObject<HTMLDivElement | null>;
  page?: boolean;
}) {
  const track = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y: number; top: number } | null>(null);
  const target = () => (page ? document.scrollingElement : scroller?.current) as HTMLElement | null;

  useEffect(() => {
    const el = (page ? document.scrollingElement : scroller?.current) as HTMLElement | null;
    const bar = track.current;
    const knob = thumb.current;
    if (!el || !bar || !knob) return;
    let frame = 0;
    const paint = () => {
      frame = 0;
      const range = el.scrollHeight - el.clientHeight;
      bar.hidden = range <= 1;
      if (bar.hidden) return;
      const length = bar.clientHeight;
      const size = Math.max(MIN_THUMB, (el.clientHeight / el.scrollHeight) * length);
      const at = Math.min(1, Math.max(0, el.scrollTop / range));
      knob.style.height = `${size}px`;
      knob.style.transform = `translateY(${at * (length - size)}px)`;
    };
    const queue = () => {
      frame ||= requestAnimationFrame(paint);
    };
    const listen: EventTarget = page ? window : el;
    listen.addEventListener("scroll", queue, { passive: true });
    window.addEventListener("resize", queue);
    const sizes = new ResizeObserver(queue);
    const watch = () => {
      sizes.disconnect();
      sizes.observe(page ? document.body : el);
      if (!page) for (const child of el.children) sizes.observe(child);
      queue();
    };
    watch();
    const kids = new MutationObserver(watch);
    if (!page) kids.observe(el, { childList: true });
    paint();
    return () => {
      cancelAnimationFrame(frame);
      listen.removeEventListener("scroll", queue);
      window.removeEventListener("resize", queue);
      sizes.disconnect();
      kids.disconnect();
    };
  }, [page, scroller]);

  const onPointerDown = (e: PointerEvent) => {
    const el = target();
    const knob = thumb.current;
    if (!el || !knob || e.button !== 0) return;
    e.preventDefault(); // keep focus and text selection where they are
    const box = knob.getBoundingClientRect();
    if (e.clientY < box.top || e.clientY > box.bottom) {
      const smooth = !matchMedia("(prefers-reduced-motion: reduce)").matches;
      el.scrollBy({
        top: (e.clientY < box.top ? -1 : 1) * el.clientHeight * 0.9,
        behavior: smooth ? "smooth" : "auto",
      });
      return;
    }
    track.current?.setPointerCapture(e.pointerId);
    track.current?.setAttribute("data-dragging", "");
    drag.current = { y: e.clientY, top: el.scrollTop };
  };
  const onPointerMove = (e: PointerEvent) => {
    const el = target();
    if (!drag.current || !el || !track.current || !thumb.current) return;
    const travel = track.current.clientHeight - thumb.current.offsetHeight;
    const perPixel = (el.scrollHeight - el.clientHeight) / (travel || 1);
    el.scrollTo({ top: drag.current.top + (e.clientY - drag.current.y) * perPixel, behavior: "instant" });
  };
  const end = () => {
    drag.current = null;
    track.current?.removeAttribute("data-dragging");
  };

  return (
    <div
      ref={track}
      aria-hidden
      hidden
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      className={cn(
        "group/bar z-50 w-3.5 touch-none select-none",
        // The page's own starts under the desktop window's strip.
        page ? "fixed top-[calc(var(--titlebar,0px)+0.25rem)] right-0.5 bottom-1" : "absolute inset-y-1 right-0.5",
      )}
    >
      <div
        ref={thumb}
        className="absolute right-0 top-0 flex w-full justify-end"
      >
        <div className="h-full w-1 rounded-full bg-muted opacity-35 transition-[width,opacity] duration-150 group-hover/bar:w-2 group-hover/bar:opacity-60 group-data-[dragging]/bar:w-2 group-data-[dragging]/bar:opacity-80" />
      </div>
    </div>
  );
}

/** Put once in the layout. Without JavaScript the native bar remains. */
export function PageScrollbar() {
  return (
    <div data-ui-page-scrollbar>
      <Scrollbar page />
    </div>
  );
}

type ScrollAreaProps = ComponentProps<"div"> & {
  /** Props for the element that scrolls (ref, onScroll, aria-label, tabIndex). */
  scrollerProps?: ComponentProps<"div">;
};

/**
 * `className` sizes the box; give it a height or max-height. Set
 * `scrollerProps["aria-label"]` when the content has nothing focusable.
 */
export function ScrollArea({ className, children, scrollerProps, ...props }: ScrollAreaProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const { ref, className: scrollerClass, ...rest } = scrollerProps ?? {};
  useImperativeHandle(ref, () => scroller.current as HTMLDivElement, []);
  return (
    <div className={cn("relative flex min-h-0 flex-col overflow-hidden", className)} {...props}>
      <div
        ref={scroller}
        tabIndex={0}
        role={rest["aria-label"] ? "region" : undefined}
        className={cn(
          "ui-scroller min-h-0 flex-1 overflow-y-auto overscroll-contain focus-visible:-outline-offset-3",
          scrollerClass,
        )}
        {...rest}
      >
        {children}
      </div>
      <Scrollbar scroller={scroller} />
    </div>
  );
}
