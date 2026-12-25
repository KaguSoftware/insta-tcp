"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button, IconButton, Menu, SearchField, useToast } from "@/components/ui";
import { api, toApiError } from "@/lib/api";
import type { ApiError, FoundHighlight } from "@/lib/types";
import { HISTORY } from "../shared/nav";
import { StateMessage } from "../shared/StateMessage";
import { useStore } from "../shared/useStore";
import { copyText } from "../transcript/clipboard";
import { NOTE_LIMIT } from "../transcript/HighlightBar";
import { useGone } from "./pending";
import { useRemoveHighlight } from "./useRemoveHighlight";

interface Found {
  query: string;
  highlights: FoundHighlight[];
  total: number;
}

/** Every highlight, newest first. More are fetched as the end comes near. */
function useHighlightList(query: string) {
  // Any job's highlights changing, or a reconnect, may change the list.
  const changed = useStore((s) => s.highlights);
  const epoch = useStore((s) => s.epoch);
  const [found, setFound] = useState<Found | null>(null);
  const [failure, setFailure] = useState<ApiError | null>(null);
  const [pages, setPages] = useState({ query, count: 1 });
  const [attempt, setAttempt] = useState(0);
  const count = pages.query === query ? pages.count : 1;

  useEffect(() => {
    const abort = new AbortController();
    const load = async () => {
      const highlights: FoundHighlight[] = [];
      let total = 0;
      for (let page = 0; page < count; page++) {
        const next = await api.highlights({ q: query, offset: highlights.length }, abort.signal);
        highlights.push(...next.highlights);
        total = next.total;
        if (!next.highlights.length || highlights.length >= total) break;
      }
      setFound({ query, highlights, total });
      setFailure(null);
    };
    load().catch((cause) => {
      if (!abort.signal.aborted) setFailure(toApiError(cause));
    });
    return () => abort.abort();
  }, [query, count, changed, epoch, attempt]);

  const replace = (next: Partial<FoundHighlight> & { id: string }) =>
    setFound((was) => was && { ...was, highlights: was.highlights.map((h) => (h.id === next.id ? { ...h, ...next } : h)) });

  return {
    found,
    failure,
    replace,
    more: () => {
      if (found && found.query === query && found.highlights.length < found.total && found.highlights.length >= count * 100) setPages({ query, count: count + 1 });
    },
    reload: () => setAttempt((n) => n + 1),
  };
}

function NoteEditor({ note, onSave, onCancel }: { note: string; onSave: (note: string | null) => Promise<void>; onCancel: () => void }) {
  const [draft, setDraft] = useState(note);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const save = async () => {
    if (saving) return;
    setSaving(true);
    setFailed(null);
    try {
      await onSave(draft.trim() || null);
    } catch (cause) {
      setFailed(toApiError(cause).message);
      setSaving(false);
    }
  };
  return (
    <div className="mt-2 flex flex-col gap-2">
      <textarea
        autoFocus
        dir="auto"
        aria-label="Note for this highlight"
        placeholder="Note"
        maxLength={NOTE_LIMIT}
        rows={3}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onCancel();
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void save();
        }}
        className="w-full resize-none rounded-chip bg-fill px-2.5 py-2 text-base"
      />
      {failed ? (
        <p role="alert" className="text-sm text-danger">
          {failed}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="quiet" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" loading={saving} onClick={() => void save()}>
          Save
        </Button>
      </div>
    </div>
  );
}

export function HighlightsScreen() {
  const router = useRouter();
  const { toast } = useToast();
  const remove = useRemoveHighlight();
  const gone = useGone();
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const { found, failure, replace, more, reload } = useHighlightList(query);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => setQuery(typed.trim()), 200);
    return () => clearTimeout(timer);
  }, [typed]);

  const latest = useRef(more);
  useEffect(() => {
    latest.current = more;
  });
  const loaded = found?.highlights.length ?? 0;
  useEffect(() => {
    const node = end.current;
    if (!node) return;
    // Watched anew after each page, so a screen that is still not full asks again.
    const near = new IntersectionObserver(([entry]) => entry.isIntersecting && latest.current(), { rootMargin: "600px" });
    near.observe(node);
    return () => near.disconnect();
  }, [loaded]);

  const list = found?.highlights.filter((h) => !gone.has(h.id)) ?? [];
  const total = found ? found.total - (found.highlights.length - list.length) : 0;

  const copy = async (text: string) => {
    try {
      await copyText(text);
      toast({ title: "Copied" });
    } catch {
      toast({ title: "Could not copy.", description: "Select the text and copy it yourself.", tone: "danger" });
    }
  };

  return (
    <main className="mx-auto w-full max-w-[40rem] px-5 pt-8 pb-24 lg:pt-16">
      <title>Highlights</title>
      {/* The count shares the heading's line, so searching moves nothing. */}
      <div className="flex min-h-10 items-center gap-4">
        <h1 data-fallback tabIndex={-1} className="shrink-0 text-2xl outline-none focus-visible:outline-none">
          Highlights
        </h1>
        <p role="status" dir="auto" className="min-w-0 flex-1 truncate pt-1.5 text-sm text-muted tabular-nums">
          {found?.query ? `${total} ${total === 1 ? "match" : "matches"} for “${found.query}”` : ""}
        </p>
      </div>
      <SearchField label="Search highlights" placeholder="Search" value={typed} onValueChange={setTyped} className="mt-4" />

      {failure && !found ? (
        <div className="pt-8">
          <StateMessage state="error" title={failure.message} hint={failure.hint}>
            <Button variant="primary" icon="retry" onClick={reload}>
              Try again
            </Button>
          </StateMessage>
        </div>
      ) : null}
      {failure && found ? (
        <p role="alert" className="pt-4 text-sm text-muted">
          <span className="text-danger">{failure.message}</span> {failure.hint}
        </p>
      ) : null}

      <ul className="mt-6">
        {list.map((h) => (
          <li key={h.id} className="border-t border-line py-5 first:border-t-0">
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <p dir="auto" className="font-read text-lg leading-[1.6] text-pretty [overflow-wrap:anywhere]">
                  <span className="box-decoration-clone rounded-[0.25em] bg-highlight px-[0.12em] py-[0.08em]">{h.text}</span>
                </p>
                {editing === h.id ? (
                  <NoteEditor
                    note={h.note ?? ""}
                    onCancel={() => setEditing(null)}
                    onSave={async (note) => {
                      const saved = await api.noteHighlight(h.id, note);
                      replace({ id: h.id, note: saved.note });
                      setEditing(null);
                    }}
                  />
                ) : h.note ? (
                  <p dir="auto" className="mt-2 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
                    {h.note}
                  </p>
                ) : null}
                <Link
                  href={`/t/${h.jobId}?h=${encodeURIComponent(h.id)}`}
                  dir="auto"
                  className="mt-2 line-clamp-2 w-fit rounded-chip text-sm text-muted underline underline-offset-4 [overflow-wrap:anywhere] hover:text-text pointer-coarse:py-2.5"
                >
                  {h.title || "Untitled"}
                </Link>
              </div>
              <Menu
                trigger={<IconButton icon="more" label="More for this highlight" />}
                items={[
                  { label: "Copy", icon: "copy", onSelect: () => void copy(h.text) },
                  { label: h.note ? "Edit note" : "Add note", icon: "note", opens: true, onSelect: () => setEditing(h.id) },
                  { label: "Delete", icon: "trash", danger: true, onSelect: () => remove(h) },
                ]}
              />
            </div>
          </li>
        ))}
      </ul>

      {found && !list.length && found.query ? <p className="text-sm text-muted [overflow-wrap:anywhere]">Nothing mentions “{found.query}”.</p> : null}
      {found && !list.length && !found.query && !typed ? (
        <StateMessage title="Your highlights will collect here." hint="Select words in a transcript and choose Highlight.">
          <Button variant="primary" icon="history" onClick={() => router.push(HISTORY)}>
            Open History
          </Button>
        </StateMessage>
      ) : null}
      {/* Always here, so the watcher never holds a dead element. */}
      <div ref={end} className="h-px" />
    </main>
  );
}
