"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "@/components/icons";
import { toApiError } from "@/lib/api";
import type { Job } from "@/lib/types";
import { mark } from "../library/marks";
import { NOTE_LIMIT } from "./HighlightBar";

const PAUSE = 800;

/** Notes not yet accepted by the server, kept until it takes them, even across pages. */
const unsaved = new Map<string, string>();

/** The text of a note as it is sent. */
const tidied = (text: string) => (text.trim() ? text : null);

/**
 * The user's own line about a transcript. It saves by itself, and what is typed is
 * only ever replaced by what the user types: job events never reach into the field.
 */
export function Note({ job }: { job: Job }) {
  const [draft, setDraft] = useState<string | null>(() => unsaved.get(job.id) ?? null);
  const [editing, setEditing] = useState(false);
  const [failed, setFailed] = useState(() => unsaved.has(job.id));
  const latest = useRef(job);
  useEffect(() => {
    latest.current = job;
  });
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const field = useRef<HTMLTextAreaElement>(null);
  // One save at a time, so an older one can never land after a newer one.
  const queue = useRef(Promise.resolve());

  const again = useRef(() => {});
  const save = useCallback(() => {
    clearTimeout(timer.current);
    queue.current = queue.current.then(async () => {
      const text = unsaved.get(latest.current.id);
      if (text === undefined) return;
      const { id } = latest.current;
      try {
        await mark(latest.current, { note: tidied(text) });
        if (unsaved.get(id) === text) unsaved.delete(id);
        setFailed(false);
        // Saved and not being typed in: from here the job's own copy shows.
        if (!unsaved.has(id) && document.activeElement !== field.current) setDraft(null);
      } catch (cause) {
        setFailed(true);
        if (toApiError(cause).code === "network") timer.current = setTimeout(() => again.current(), 8000);
      }
    });
  }, []);

  useEffect(() => {
    again.current = save;
    const id = latest.current.id;
    // Closing or reloading: a request that outlives the page.
    const leave = () => {
      const text = unsaved.get(id);
      if (text === undefined) return;
      void fetch(`/api/jobs/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "X-Insa": "1" },
        body: JSON.stringify({ note: tidied(text) }),
        keepalive: true,
      });
    };
    addEventListener("pagehide", leave);
    // Also a note left from a save that failed earlier.
    save();
    return () => {
      removeEventListener("pagehide", leave);
      save();
    };
  }, [save]);

  const type = (text: string) => {
    setDraft(text);
    unsaved.set(job.id, text);
    clearTimeout(timer.current);
    timer.current = setTimeout(save, PAUSE);
  };

  const value = draft ?? job.note ?? "";
  if (!editing && !value.trim() && !failed) {
    return (
      <button
        type="button"
        onClick={() => setEditing(true)}
        className="-ml-2 mt-1 flex h-8 items-center gap-2 rounded-chip px-2 text-sm font-medium text-muted hover:bg-fill hover:text-text pointer-coarse:h-11"
      >
        <Icon name="note" size={18} />
        Add a note
      </button>
    );
  }

  const box = "col-start-1 row-start-1 w-full min-w-0 px-2 py-1 text-left text-sm whitespace-pre-wrap [overflow-wrap:anywhere] pointer-coarse:py-2.5";
  return (
    <div className="-mx-2 mt-1">
      <div className="flex items-start">
        <Icon name="note" size={18} className="mt-1.5 ml-2 shrink-0 text-muted pointer-coarse:mt-3" />
        {/* The hidden copy gives the field its height, so it is as tall as what is in it. */}
        <div className="grid max-h-64 min-w-0 flex-1 overflow-y-auto">
          <div aria-hidden className={`${box} invisible`}>
            {value}{" "}
          </div>
          <textarea
            ref={field}
            autoFocus={editing}
            dir="auto"
            rows={1}
            aria-label="Note"
            placeholder="Add a note"
            maxLength={NOTE_LIMIT}
            value={value}
            onFocus={() => setEditing(true)}
            onBlur={() => {
              setEditing(false);
              save();
            }}
            onChange={(e) => type(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.currentTarget.blur();
              }
            }}
            className={`${box} h-full resize-none overflow-hidden rounded-chip bg-transparent hover:bg-fill focus:bg-fill focus-visible:-outline-offset-2`}
          />
        </div>
      </div>
      {/* Its line is there whenever the field is in use, so a message moves nothing. */}
      {editing || failed ? (
        <p role="status" className="flex min-h-5 justify-between gap-3 px-2 text-xs text-muted tabular-nums">
          <span className={failed ? "text-danger" : ""}>{failed ? "Not saved yet. It will be tried again." : ""}</span>
          {value.length > NOTE_LIMIT - 500 ? <span>{NOTE_LIMIT - value.length} left</span> : null}
        </p>
      ) : null}
    </div>
  );
}
