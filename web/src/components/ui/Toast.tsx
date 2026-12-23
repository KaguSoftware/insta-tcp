"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { cn } from "./cn";
import { spring } from "./spring";

type ToastOptions = {
  title: string;
  description?: string;
  tone?: "plain" | "success" | "danger";
  /** e.g. { label: "Undo", onClick }. Running it closes the toast. */
  action?: {
    label: string;
    onClick: () => void;
    /** Also runs on Ctrl+Z (or Cmd+Z) for as long as the toast is up. */
    undo?: boolean;
  };
  /** ms. Defaults to 5000, or 8000 with an action. `Infinity` stays. */
  duration?: number;
};
type Toast = ToastOptions & { id: number };
type ToastApi = { toast: (options: ToastOptions) => number; dismiss: (id: number) => void };

const ToastContext = createContext<ToastApi | null>(null);

export function useToast() {
  const api = useContext(ToastContext);
  if (!api) throw new Error("useToast needs a <ToastProvider>");
  return api;
}

function ToastItem({ item, paused, undoable, onClose }: { item: Toast; paused: boolean; undoable: boolean; onClose: (id: number) => void }) {
  const reduced = useReducedMotion();
  const left = useRef(item.duration ?? (item.action ? 8000 : 5000));

  useEffect(() => {
    if (paused || left.current === Infinity) return;
    const started = performance.now();
    const timer = setTimeout(() => onClose(item.id), left.current);
    return () => {
      clearTimeout(timer);
      left.current = Math.max(1000, left.current - (performance.now() - started));
    };
  }, [paused, item.id, onClose]);

  useEffect(() => {
    if (!undoable) return;
    const key = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "z" || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.repeat) return;
      // Typed text has its own undo.
      const field = (e.target as Element).closest?.("input, textarea") as HTMLInputElement | null;
      if (field?.value) return;
      e.preventDefault();
      item.action?.onClick();
      onClose(item.id);
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [undoable, item, onClose]);

  const press =
    "min-h-8 shrink-0 rounded-full px-3 font-medium outline-current transition-[transform,opacity] duration-100 active:scale-[0.97] pointer-coarse:min-h-11";

  return (
    <motion.li
      layout={reduced ? false : "position"}
      initial={reduced ? { opacity: 0 } : { opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      exit={reduced ? { opacity: 0 } : { opacity: 0, y: 16 }}
      transition={spring.quick}
      onKeyDown={(e) => e.key === "Escape" && onClose(item.id)}
      className="pointer-events-auto flex max-w-full items-center gap-3 rounded-3xl bg-action py-1.5 pl-4 pr-1.5 text-sm text-on-action shadow-lift dark:bg-fill dark:text-text"
    >
      <span className="min-w-0 py-1">
        {item.title}
        {item.description ? <span className="block opacity-70">{item.description}</span> : null}
      </span>
      {item.action?.undo ? <span className="sr-only">Press {/mac|iphone|ipad/i.test(navigator.platform) ? "Command" : "Control"} Z to undo.</span> : null}
      {item.action ? (
        <button
          type="button"
          onClick={() => {
            item.action?.onClick();
            onClose(item.id);
          }}
          className={cn(press, "underline underline-offset-4 hover:opacity-80")}
        >
          {item.action.label}
        </button>
      ) : item.duration === Infinity ? (
        <button type="button" onClick={() => onClose(item.id)} className={cn(press, "opacity-70")}>
          Dismiss
        </button>
      ) : (
        <span className="h-8 w-1" />
      )}
    </motion.li>
  );
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [hidden, setHidden] = useState(false);
  const next = useRef(0);

  const dismiss = useCallback((id: number) => {
    setItems((list) => list.filter((t) => t.id !== id));
    // A removed element never fires leave or blur, so reset both.
    setHover(false);
    setFocus(false);
  }, []);
  const toast = useCallback((options: ToastOptions) => {
    const id = ++next.current;
    setItems((list) => [...list.slice(-2), { ...options, id }]);
    return id;
  }, []);
  const newestUndo = items.findLast((t) => t.action?.undo)?.id;
  const api = useMemo(() => ({ toast, dismiss }), [toast, dismiss]);

  useEffect(() => {
    const change = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", change);
    return () => document.removeEventListener("visibilitychange", change);
  }, []);

  return (
    <ToastContext.Provider value={api}>
      {children}
      {/* Always mounted, so screen readers hear additions. */}
      <ol
        aria-live="polite"
        aria-relevant="additions text"
        aria-label="Notifications"
        onPointerEnter={() => setHover(true)}
        onPointerLeave={() => setHover(false)}
        onFocus={() => setFocus(true)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) setFocus(false);
        }}
        // Stays clickable while a modal dialog is open.
        onPointerDown={(e) => e.stopPropagation()}
        className="pointer-events-none fixed inset-x-3 bottom-[calc(var(--dock,0px)+max(1rem,env(safe-area-inset-bottom)))] z-[80] mx-auto flex max-w-md flex-col items-center gap-2"
      >
        <AnimatePresence initial={false} mode="popLayout">
          {items.map((item) => (
            <ToastItem key={item.id} item={item} undoable={item.id === newestUndo} paused={hover || focus || hidden} onClose={dismiss} />
          ))}
        </AnimatePresence>
      </ol>
    </ToastContext.Provider>
  );
}
