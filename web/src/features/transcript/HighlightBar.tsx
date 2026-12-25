"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button, useToast } from "@/components/ui";
import { toApiError } from "@/lib/api";
import { anchorOf, type Layout, type Point } from "@/lib/highlights";
import type { Highlight, NewHighlight, TextLang } from "@/lib/types";
import { useRemoveHighlight } from "../highlights/useRemoveHighlight";
import { useShortcut } from "../shared/shortcuts";
import { copyText } from "./clipboard";
import { isSaving } from "./useHighlights";

export const NOTE_LIMIT = 5000;

/** The part of the selection that lies in one marked text, as places the layout knows. */
function selected(range: Range): { container: HTMLElement; lang: TextLang; from: Point; to: Point } | null {
  const holder = (node: Node) => (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>("[data-hl]");
  const container = holder(range.startContainer) ?? holder(range.endContainer);
  if (!container) return null;
  let from: Point | null = null;
  let to: Point | null = null;
  for (const run of container.querySelectorAll<HTMLElement>("[data-run]")) {
    if (!range.intersectsNode(run)) {
      if (from) break;
      continue;
    }
    const part = document.createRange();
    part.selectNodeContents(run);
    if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0) part.setStart(range.startContainer, range.startOffset);
    if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0) part.setEnd(range.endContainer, range.endOffset);
    const head = document.createRange();
    head.selectNodeContents(run);
    head.setEnd(part.startContainer, part.startOffset);
    const offset = head.toString().length;
    const key = run.dataset.run!;
    from ??= { run: key, offset };
    to = { run: key, offset: offset + part.toString().length };
  }
  return from && to ? { container, lang: container.dataset.hl as TextLang, from, to } : null;
}

type Open =
  | { kind: "selection"; words: NewHighlight; rect: DOMRect }
  | { kind: "highlight"; id: string; rect: DOMRect; from: HTMLElement };

const touch = () => matchMedia("(pointer: coarse)").matches;

/**
 * The bar beside selected words, and the same bar for a highlight that was pressed.
 * It floats over the page, so nothing moves for it.
 */
export function HighlightBar({
  root,
  layoutFor,
  highlights,
  add,
  setNote,
}: {
  /** Holds the texts that can be marked. */
  root: HTMLElement | null;
  layoutFor: (lang: TextLang) => Layout | null;
  highlights: readonly Highlight[];
  add: (highlight: NewHighlight) => Promise<void>;
  setNote: (id: string, note: string | null) => Promise<void>;
}) {
  const { toast } = useToast();
  const removeHighlight = useRemoveHighlight();
  const [open, setOpen] = useState<Open | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const editing = draft !== null;

  const close = useCallback(() => {
    setOpen(null);
    setDraft(null);
    setFailed(null);
  }, []);

  const read = useCallback((): { words: NewHighlight; rect: DOMRect } | null => {
    const selection = getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
    const range = selection.getRangeAt(0);
    const hit = selected(range);
    const layout = hit && root?.contains(hit.container) ? layoutFor(hit.lang) : null;
    const anchor = layout && hit ? anchorOf(layout, hit.from, hit.to) : null;
    return anchor && hit ? { words: { ...anchor, lang: hit.lang, note: null }, rect: range.getBoundingClientRect() } : null;
  }, [root, layoutFor]);

  // Follow the selection, once it has settled and nothing is being dragged.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let down = false;
    const look = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        // Using the bar, or typing its note, is not a change of selection.
        if (down || editing || bar.current?.contains(document.activeElement)) return;
        const found = read();
        setOpen((was) => (found ? { kind: "selection", ...found } : was?.kind === "selection" ? null : was));
      }, 180);
    };
    const press = (e: PointerEvent) => {
      if (bar.current?.contains(e.target as Node)) return;
      // A finger moving the selection's handles sends no pointer events to wait for.
      down = e.pointerType !== "touch";
      if (!editing) setOpen((was) => (was?.kind === "highlight" ? null : was));
    };
    const release = () => {
      if (!down) return;
      down = false;
      look();
    };
    document.addEventListener("selectionchange", look);
    addEventListener("pointerdown", press, true);
    addEventListener("pointerup", release, true);
    addEventListener("pointercancel", release, true);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("selectionchange", look);
      removeEventListener("pointerdown", press, true);
      removeEventListener("pointerup", release, true);
      removeEventListener("pointercancel", release, true);
    };
  }, [read, editing]);

  // A pressed highlight opens its bar instead of playing what is under it.
  useEffect(() => {
    if (!root) return;
    const press = (e: Event) => {
      const mark = (e.target as Element).closest<HTMLElement>("[data-h]");
      if (!mark || getSelection()?.isCollapsed === false) return;
      if (e instanceof KeyboardEvent && e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      e.stopPropagation();
      const ids = mark.dataset.h!.split(" ");
      // Where they overlap, the one with the fewest words is the one meant.
      const found = highlights.filter((h) => ids.includes(h.id) && !isSaving(h)).sort((a, b) => a.text.length - b.text.length)[0];
      if (!found) return;
      setDraft(null);
      setFailed(null);
      setOpen({ kind: "highlight", id: found.id, rect: mark.getClientRects()[0] ?? mark.getBoundingClientRect(), from: mark });
      // From the keyboard, go on into the bar.
      if (e instanceof KeyboardEvent) requestAnimationFrame(() => bar.current?.querySelector("button")?.focus({ preventScroll: true }));
    };
    root.addEventListener("click", press, true);
    root.addEventListener("keydown", press, true);
    return () => {
      root.removeEventListener("click", press, true);
      root.removeEventListener("keydown", press, true);
    };
  }, [root, highlights]);

  const isOpen = open !== null;
  useEffect(() => {
    if (!isOpen) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (open?.kind === "highlight" && bar.current?.contains(document.activeElement)) open.from.focus({ preventScroll: true });
        if (open?.kind === "selection") getSelection()?.removeAllRanges();
        close();
      } else if (e.key === "Tab" && !bar.current?.contains(document.activeElement)) {
        // The bar is at the end of the page; Tab goes straight to it.
        e.preventDefault();
        bar.current?.querySelector<HTMLElement>("button, textarea")?.focus({ preventScroll: true });
      }
    };
    // Its words move away under it. Not while a note is typed: a keyboard coming up scrolls.
    const scrolled = () => {
      if (!editing) close();
    };
    addEventListener("keydown", key, true);
    addEventListener("scroll", scrolled, { passive: true });
    addEventListener("resize", scrolled);
    return () => {
      removeEventListener("keydown", key, true);
      removeEventListener("scroll", scrolled);
      removeEventListener("resize", scrolled);
    };
  }, [isOpen, open, editing, close]);

  const current = open?.kind === "highlight" ? (highlights.find((h) => h.id === open.id) ?? null) : null;

  // Above the words, or below them near the top. A finger's bar stays at the foot, clear of the system's menu.
  useLayoutEffect(() => {
    const node = bar.current;
    if (!node || !open) return;
    const style = node.style;
    if (touch()) {
      style.left = `${Math.max(8, (innerWidth - node.offsetWidth) / 2)}px`;
      style.top = "auto";
      style.bottom = "calc(var(--dock, 0px) + max(0.75rem, env(safe-area-inset-bottom)))";
      return;
    }
    const { rect } = open;
    const ceiling = (document.querySelector("[data-strip]")?.getBoundingClientRect().bottom ?? 0) + 6;
    const above = rect.top - node.offsetHeight - 8;
    const top = above >= ceiling ? above : rect.bottom + 8;
    style.bottom = "auto";
    style.top = `${Math.min(Math.max(8, top), innerHeight - node.offsetHeight - 8)}px`;
    style.left = `${Math.min(Math.max(8, rect.left + rect.width / 2 - node.offsetWidth / 2), innerWidth - node.offsetWidth - 8)}px`;
  });

  const fail = (cause: unknown) => {
    const { message, hint } = toApiError(cause);
    toast({ title: message, description: hint, tone: "danger" });
  };

  const highlight = (words: NewHighlight) => {
    getSelection()?.removeAllRanges();
    close();
    add(words).catch(fail);
  };

  useShortcut("highlight", () => {
    const found = read();
    if (!found) return false;
    highlight(found.words);
  });

  const save = async () => {
    if (!open || draft === null || saving) return;
    const note = draft.trim() || null;
    setSaving(true);
    setFailed(null);
    try {
      if (open.kind === "selection") {
        await add({ ...open.words, note });
        getSelection()?.removeAllRanges();
      } else await setNote(open.id, note);
      close();
    } catch (cause) {
      // The note stays in the field.
      setFailed(toApiError(cause).message);
    } finally {
      setSaving(false);
    }
  };

  const copy = async (text: string) => {
    try {
      await copyText(text);
      close();
      toast({ title: "Copied" });
    } catch {
      toast({ title: "Could not copy.", description: "Select the text and copy it yourself.", tone: "danger" });
    }
  };

  if (!open || (open.kind === "highlight" && !current)) return null;

  let body: ReactNode;
  if (editing) {
    body = (
      <div className="flex w-72 max-w-full flex-col gap-2 p-1">
        <textarea
          autoFocus
          dir="auto"
          aria-label="Note for this highlight"
          placeholder="Note"
          maxLength={NOTE_LIMIT}
          rows={3}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e: ReactKeyboardEvent) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void save();
          }}
          className="w-full resize-none rounded-chip bg-fill px-2.5 py-2 text-base"
        />
        {failed ? (
          <p role="alert" className="text-sm text-danger">
            {failed}
          </p>
        ) : null}
        <div className="flex justify-end gap-1">
          <Button size="sm" variant="quiet" onClick={() => (open.kind === "selection" ? close() : setDraft(null))}>
            Cancel
          </Button>
          <Button size="sm" loading={saving} onClick={() => void save()}>
            Save
          </Button>
        </div>
      </div>
    );
  } else if (open.kind === "selection") {
    body = (
      <div className="flex gap-1">
        <Button size="sm" variant="quiet" icon="highlight" aria-keyshortcuts="H" onClick={() => highlight(open.words)}>
          Highlight
        </Button>
        <Button size="sm" variant="quiet" icon="note" onClick={() => setDraft("")}>
          Add note
        </Button>
      </div>
    );
  } else if (current) {
    body = (
      <div className="flex max-w-full flex-col gap-1">
        {current.note ? (
          <p dir="auto" className="max-h-32 w-72 max-w-full overflow-y-auto px-2.5 py-1.5 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
            {current.note}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-center gap-1">
          <Button size="sm" variant="quiet" icon="note" onClick={() => setDraft(current.note ?? "")}>
            {current.note ? "Edit note" : "Add note"}
          </Button>
          <Button size="sm" variant="quiet" icon="copy" onClick={() => void copy(current.text)}>
            Copy
          </Button>
          <Button
            size="sm"
            variant="quiet"
            icon="trash"
            onClick={() => {
              removeHighlight(current);
              close();
            }}
          >
            Remove
          </Button>
        </div>
      </div>
    );
  }

  return createPortal(
    <div
      ref={bar}
      role="dialog"
      aria-label="Highlight"
      data-state="open"
      // Pressing a button must not clear the selection it acts on.
      onPointerDown={(e) => {
        if (!(e.target as Element).closest("textarea")) e.preventDefault();
      }}
      onMouseDown={(e) => {
        if (!(e.target as Element).closest("textarea")) e.preventDefault();
      }}
      className="ui-pop fixed z-[57] max-w-[calc(100vw-1rem)] rounded-control bg-surface p-1 text-text shadow-lift"
    >
      {body}
    </div>,
    document.body,
  );
}
