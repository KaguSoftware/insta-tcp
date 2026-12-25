"use client";

import { AnimatePresence, useReducedMotion } from "motion/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Button, IconButton, Menu, SearchField, SegmentedControl } from "@/components/ui";
import { countIn, folderPath, foldersAround, foldersIn } from "@/lib/folders";
import { dayGroup } from "@/lib/format";
import { isSending, set } from "@/lib/store";
import type { Folder, Job } from "@/lib/types";
import { Icon } from "@/components/icons";
import { pasteLink } from "../shared/intake";
import { goNew, HISTORY, PAGE_SEARCH, SIDE_SEARCH } from "../shared/nav";
import { useSecure } from "../shared/media";
import { StateMessage } from "../shared/StateMessage";
import { ariaKeys, keyLabel, useMac } from "../shared/shortcuts";
import { useStore } from "../shared/useStore";
import { useJobActions, useManyActions } from "./actions";
import { useFolderJobs, useJobs, useOlder, useSearch, useUnused } from "./data";
import { Entry } from "./Entry";
import { SelectionBar } from "./SelectionBar";
import { useStats } from "./stats";
import { Tile } from "./Tile";
import { useSelection } from "./useSelection";
import { setView, useView, type View } from "./view";

function groups(jobs: Job[]) {
  const out: [string, Job[]][] = [];
  const now = new Date();
  for (const job of jobs) {
    const name = dayGroup(job.createdAt, now);
    const last = out.at(-1);
    if (last?.[0] === name) last[1].push(job);
    else out.push([name, [job]]);
  }
  return out;
}

/** Escape in a search with text clears it, before a drawer around it can take the key and close. */
export function useEscapeClears(id: string) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const field = e.target as HTMLInputElement;
      if (e.key !== "Escape" || field.id !== id || !field.value) return;
      e.preventDefault();
      e.stopPropagation();
      set({ query: "" });
    };
    addEventListener("keydown", key, true);
    return () => removeEventListener("keydown", key, true);
  }, [id]);
}

const rows = () => [...document.querySelectorAll<HTMLElement>("[data-library] a[data-row]")];

/** The search field on screen: the page's below 1024px, the sidebar's above. */
const searchField = () => [PAGE_SEARCH, SIDE_SEARCH].map((id) => document.getElementById(id)).find((field) => field?.checkVisibility({ visibilityProperty: true }));

/** The nearest tile in the line above or below. */
function across(links: HTMLElement[], from: HTMLElement, down: boolean) {
  const box = (el: HTMLElement) => el.closest("li")!.getBoundingClientRect();
  const here = box(from);
  let best: HTMLElement | undefined;
  let score = Infinity;
  for (const link of links) {
    const there = box(link);
    const away = down ? there.top - here.top : here.top - there.top;
    // Lines first, then the closest column.
    const value = away * 1000 + Math.abs(there.left - here.left);
    if (away > 1 && value < score) [best, score] = [link, value];
  }
  return best;
}

/** Up and Down walk the rows, from the search box too. Enter opens, as links do. In the grid, Left and Right too. */
function walk(e: ReactKeyboardEvent<HTMLElement>) {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || !e.key.startsWith("Arrow")) return;
  const links = rows();
  const at = links.indexOf(e.target as HTMLElement);
  const down = e.key === "ArrowDown";
  const grid = Boolean(e.currentTarget.querySelector("[data-grid]"));
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    if (!grid || at < 0) return;
    e.preventDefault();
    links[at + (e.key === "ArrowRight" ? 1 : -1)]?.focus();
    return;
  }
  if (at < 0 && !(down && (e.target as HTMLElement).id === PAGE_SEARCH)) return;
  e.preventDefault();
  const next = at < 0 ? links[0] : grid ? across(links, links[at], down) : links[at + (down ? 1 : -1)];
  (next ?? (down ? null : searchField()))?.focus();
}

/** The sidebar's search is outside the page, so Down from it is caught here. */
function useDownFromSidebar() {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.key !== "ArrowDown" || e.altKey || e.ctrlKey || e.metaKey || (e.target as HTMLElement).id !== SIDE_SEARCH) return;
      const first = rows()[0];
      if (!first) return;
      e.preventDefault();
      first.focus();
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, []);
}

const VIEWS: { value: View; label: string; icon: "lines" | "grid" }[] = [
  { value: "list", label: "List", icon: "lines" },
  { value: "grid", label: "Grid", icon: "grid" },
];

const tiles = "grid grid-cols-2 gap-3 px-2 sm:grid-cols-3";

const heading = "px-2 pt-6 pb-2 text-sm font-[650] tracking-normal text-muted";

/** A button that stays pressed while what it says is on. */
const pressed = "aria-pressed:bg-action! aria-pressed:text-on-action!";

// Which pages are keeping to unused ones, so coming back from a transcript finds them so.
const unusedOnly = new Set<string>();

function SelectButton({ on, disabled, onClick, className }: { on: boolean; disabled: boolean; onClick: () => void; className: string }) {
  return (
    <Button data-select icon="select" aria-pressed={on} disabled={disabled} onClick={onClick} className={`${pressed} ${className}`}>
      Select
    </Button>
  );
}

/** The folders around this one, its name, and what can be done with it. */
function FolderHead({ folder }: { folder: Folder }) {
  const folders = useStore((s) => s.folders);
  const around = foldersAround(folders, folder);
  return (
    <div className="min-w-0 flex-1 max-sm:basis-full">
      {around.length ? (
        <nav aria-label="Folders around this one" className="flex flex-wrap items-center gap-x-1.5 text-sm text-muted">
          {around.map((f) => (
            <span key={f.id} className="flex min-w-0 items-center gap-1.5">
              <Link href={folderPath(f.id)} dir="auto" className="truncate rounded-chip underline underline-offset-4 hover:text-text pointer-coarse:py-2.5">
                {f.name}
              </Link>
              <span aria-hidden>/</span>
            </span>
          ))}
        </nav>
      ) : null}
      <h1 data-fallback tabIndex={-1} dir="auto" className="line-clamp-2 text-left text-2xl [overflow-wrap:anywhere] outline-none focus-visible:outline-none">
        {folder.name}
      </h1>
    </div>
  );
}

function FolderMenu({ folder }: { folder: Folder }) {
  const folders = useStore((s) => s.folders);
  const counts = useStats()?.folders;
  const many = useManyActions();
  const deeper = foldersIn(folders, folder.id).length > 0;
  const everything = { folderId: folder.id, inside: true };
  const open = (mode: "rename" | "move" | "delete") => () => set({ folderPanel: { mode, folder } });
  return (
    <Menu
      trigger={<IconButton icon="more" variant="secondary" label="More for this folder" />}
      items={[
        { label: "New folder inside", icon: "plus", opens: true, onSelect: () => set({ folderPanel: { mode: "new", parentId: folder.id } }) },
        { label: "Rename", icon: "pencil", opens: true, onSelect: open("rename") },
        { label: "Move", icon: "folder", opens: true, onSelect: open("move") },
        "separator",
        {
          label: deeper ? "Copy all, with subfolders" : "Copy all text",
          icon: "copy",
          onSelect: () => void many.copy(everything, counts ? countIn(folders, counts, folder.id) : null, deeper ? ", subfolders included" : ""),
        },
        { label: deeper ? "Export all, with subfolders (ZIP)" : "Export all (ZIP)", icon: "export", onSelect: () => void many.save(everything) },
        "separator",
        { label: "Delete folder", icon: "trash", danger: true, opens: true, onSelect: open("delete") },
      ]}
    />
  );
}

/**
 * The History page: every transcript, or what matches the search. With a folder, only what is in it;
 * "none" is the Unsorted page, what is in no folder.
 */
export function Library({ folderId }: { folderId?: string }) {
  const reduced = useReducedMotion();
  const secure = useSecure();
  const mac = useMac();
  const router = useRouter();
  const all = useJobs();
  const jobs = useStore((s) => s.jobs);
  const hidden = useStore((s) => s.hidden);
  const ready = useStore((s) => s.ready);
  const query = useStore((s) => s.query);
  // A search covers the whole library, so it belongs to History.
  const typed = folderId ? "" : query;
  const folders = useStore((s) => s.folders);
  const folder = folders.find((f) => f.id === folderId);
  const unsorted = folderId === "none";
  const title = unsorted ? "Unsorted" : folderId ? (folder?.name ?? "Folder") : "History";
  const page = folderId ?? "history";
  const [unused, setUnused] = useState(() => unusedOnly.has(page));
  const search = useSearch(typed.trim(), unused);
  const inside = useFolderJobs(folderId);
  const gettingModel = useStore((s) => s.model.transcribe.state === "downloading");
  const act = useJobActions();
  const view = useView();
  const grid = view === "grid";
  const Item = grid ? Tile : Entry;
  // History has only the newest at hand, so the unused are asked for. A folder has all it holds.
  const rest = useUnused(unused && !folderId && !typed);
  const end = useOlder(ready && !typed && !folderId && !unused, all.length);
  useEscapeClears(PAGE_SEARCH);
  useDownFromSidebar();

  // Live state wins over the copy the search returned.
  const listed = search ? search.jobs.filter((j) => !hidden.has(j.id)).map((j) => jobs[j.id] ?? j) : folderId ? inside.jobs : unused ? rest.jobs : all;
  const shown = unused ? listed.filter((j) => !j.usedAt) : listed;
  const subfolders = folder ? foldersIn(folders, folder.id) : [];
  const fetched = folderId ? inside : unused && !typed ? rest : null;
  const waiting = fetched ? (!ready || !fetched.known) && !fetched.failed && !shown.length : !ready && !all.length;
  const grouped = groups(shown);
  const selection = useSelection(
    grouped.flatMap(([, list]) => list.filter((job) => !isSending(job)).map((job) => job.id)),
    waiting,
  );
  const selected = shown.filter((job) => selection.picked.has(job.id));

  const filter = () => {
    if (unused) unusedOnly.delete(page);
    else unusedOnly.add(page);
    setUnused(!unused);
  };

  // New results start at the top. Not on arrival: coming back keeps the place.
  const answered = search?.query;
  const last = useRef(answered);
  useEffect(() => {
    if (last.current === answered) return;
    last.current = answered;
    window.scrollTo({ top: 0 });
  }, [answered]);

  let status = "";
  if (search && !search.failed) {
    const total = search.total - (search.jobs.length - shown.length);
    status = `${total} ${total === 1 ? "match" : "matches"} for “${search.query}”`;
  } else if (!search && typed.trim()) status = "Searching";

  if (folderId && !unsorted && ready && !folder) {
    return (
      <main className="mx-auto w-full max-w-[40rem] px-5 pt-8 pb-24 lg:pt-16">
        <title>Folder</title>
        <StateMessage title="This folder does not exist any more." hint="What was in it is still in History.">
          <Button variant="primary" icon="history" onClick={() => router.push(HISTORY)}>
            Open History
          </Button>
        </StateMessage>
      </main>
    );
  }

  let place = 0;
  return (
    // At least as tall as the screen, so the bar for a selection sits at the foot of it.
    <div className="flex min-h-[calc(100dvh-var(--topbar))] flex-col">
      <main onKeyDown={walk} data-library className="mx-auto w-full max-w-[40rem] flex-1 px-5 pt-8 pb-24 lg:pt-16">
        <title>{title}</title>
        {/* The count shares the heading's line, so searching moves nothing. */}
        <div className={`flex min-h-10 items-center gap-4 ${folder ? "max-sm:flex-wrap max-sm:justify-between max-sm:gap-y-3" : ""}`}>
          {folderId && !unsorted ? (
            folder ? (
              <FolderHead folder={folder} />
            ) : (
              <span className="flex-1" />
            )
          ) : (
            <>
              <h1 data-fallback tabIndex={-1} className="shrink-0 text-2xl outline-none focus-visible:outline-none">
                {title}
              </h1>
              <p role="status" dir="auto" className="min-w-0 flex-1 truncate pt-1.5 text-sm text-muted tabular-nums">
                {status}
              </p>
            </>
          )}
          <SelectButton on={selection.on} disabled={!selection.on && !shown.length} onClick={selection.toggle} className="max-sm:hidden" />
          {/* Made anew once the choice is known, so its marker starts there instead of sliding. */}
          <SegmentedControl key={view ? "known" : "unknown"} label="View" options={VIEWS} value={grid ? "grid" : "list"} onValueChange={setView} className="shrink-0" />
          {folder ? <FolderMenu folder={folder} /> : null}
        </div>
        {folderId ? null : (
          <SearchField
            id={PAGE_SEARCH}
            label="Search transcripts"
            placeholder="Search"
            shortcut={mac === null ? undefined : keyLabel("search", mac)}
            aria-keyshortcuts={ariaKeys("search", mac ?? false)}
            value={typed}
            onValueChange={(next) => set({ query: next })}
            className="mt-4 lg:hidden"
          />
        )}
        <div className="mt-3 flex flex-wrap justify-between gap-2">
          <Button icon={unused ? "check" : "used"} aria-pressed={unused} onClick={filter} className={pressed}>
            Unused only
          </Button>
          <SelectButton on={selection.on} disabled={!selection.on && !shown.length} onClick={selection.toggle} className="sm:hidden" />
        </div>
        <p role="status" className="sr-only">
          {selection.on ? `${selected.length} selected` : ""}
        </p>
        {subfolders.length ? (
          <ul aria-label="Folders inside" className="-mx-2 mt-4 flex flex-col gap-0.5">
            {subfolders.map((f) => (
              <li key={f.id}>
                <Link href={folderPath(f.id)} className="flex h-11 items-center gap-3 rounded-control px-2 font-medium hover:bg-fill">
                  <Icon name="folder" />
                  <span dir="auto" className="min-w-0 flex-1 truncate text-left">
                    {f.name}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : null}
        <div data-list data-grid={grid || undefined} {...selection.list} className={`-mx-2 mt-2 ${selection.on ? "select-none" : ""}`}>
          {grouped.map(([name, list]) => (
            <section key={name} aria-label={name}>
              <h2 className={heading}>{name}</h2>
              <ul className={`relative ${grid ? tiles : "flex flex-col gap-0.5"}`}>
                <AnimatePresence key={grid ? "grid" : "list"} initial={false} mode="popLayout" custom={{ still: Boolean(search) || Boolean(reduced), instant: false }}>
                  {list.map((job) => (
                    <Item
                      key={job.id}
                      job={job}
                      current={false}
                      gettingModel={gettingModel}
                      place={place++}
                      names
                      searching={Boolean(search)}
                      selecting={selection.on}
                      picked={selection.picked.has(job.id)}
                      onAction={act}
                    />
                  ))}
                </AnimatePresence>
              </ul>
            </section>
          ))}
          {search && !shown.length ? (
            <p className="px-2 pt-5 text-sm text-muted [overflow-wrap:anywhere]">
              {search.failed ?? `Nothing ${unused ? "unused " : ""}mentions “${search.query}”.`}
            </p>
          ) : null}
          {search && search.total > search.jobs.length ? <p className="px-2 pt-3 text-sm text-muted">These are the newest {search.jobs.length} matches.</p> : null}
          {folder && !listed.length && !waiting ? (
            <p className="px-2 pt-5 text-muted">
              {inside.failed || "No transcripts in here yet. To add one, open the more menu beside it in History and choose Add to folder."}
            </p>
          ) : null}
          {!search && !typed && !waiting && !shown.length && unused && (listed.length || (!folderId && all.length)) ? (
            <p className="px-2 pt-5 text-muted">{rest.failed || "Everything here has been used."}</p>
          ) : null}
          {unsorted && !listed.length && !waiting ? (
            <div className="px-2 pt-5">
              {inside.failed ? (
                <p className="text-muted">{inside.failed}</p>
              ) : (
                <StateMessage title="Everything is sorted.">
                  <Button variant="primary" icon="history" onClick={() => router.push(HISTORY)}>
                    Open History
                  </Button>
                </StateMessage>
              )}
            </div>
          ) : null}
          {ready && !all.length && !typed && !folderId ? (
            <div className="px-2 pt-5">
              <StateMessage title="Your transcripts will collect here.">
                <Button
                  variant="primary"
                  icon={secure ? "paste" : "plus"}
                  onClick={async () => {
                    goNew(HISTORY, router.push);
                    if (secure) await pasteLink();
                  }}
                >
                  {secure ? "Paste your first link" : "New transcript"}
                </Button>
              </StateMessage>
            </div>
          ) : null}
          {/* The same boxes as a heading and three rows, so nothing moves when they arrive. */}
          {waiting ? (
            <div aria-hidden>
              <p className={heading}>
                <span className="inline-block h-2.5 w-16 rounded-full bg-fill" />
              </p>
              <ul className={grid ? tiles : "flex flex-col gap-0.5"}>
                {[0, 1, 2].map((i) =>
                  grid ? (
                    <li key={i} className="aspect-[3/4] rounded-control bg-fill" />
                  ) : (
                    <li key={i} className="flex h-21 items-center gap-3.5 pl-2">
                      <span className="h-13 w-10 rounded-chip bg-fill" />
                      <span className="h-2.5 w-36 rounded-full bg-fill" />
                    </li>
                  ),
                )}
              </ul>
            </div>
          ) : null}
          {/* Always here: a search that took it away would leave the watcher with a dead element. */}
          <div ref={end} className="h-px" />
        </div>
      </main>
      <SelectionBar open={selection.on} jobs={selected} onEnd={selection.end} />
    </div>
  );
}
