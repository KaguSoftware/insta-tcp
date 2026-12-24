"use client";

import { AnimatePresence, useReducedMotion } from "motion/react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Button, SearchField, SegmentedControl } from "@/components/ui";
import { dayGroup } from "@/lib/format";
import { set } from "@/lib/store";
import type { Job } from "@/lib/types";
import { pasteLink } from "../shared/intake";
import { goNew, HISTORY, PAGE_SEARCH, SIDE_SEARCH } from "../shared/nav";
import { useSecure } from "../shared/media";
import { StateMessage } from "../shared/StateMessage";
import { ariaKeys, keyLabel, useMac } from "../shared/shortcuts";
import { useStore } from "../shared/useStore";
import { useJobActions } from "./actions";
import { useJobs, useOlder, useSearch } from "./data";
import { Entry } from "./Entry";
import { Tile } from "./Tile";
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

/** The History page: every transcript, or what matches the search. */
export function Library() {
  const reduced = useReducedMotion();
  const secure = useSecure();
  const mac = useMac();
  const router = useRouter();
  const all = useJobs();
  const jobs = useStore((s) => s.jobs);
  const hidden = useStore((s) => s.hidden);
  const ready = useStore((s) => s.ready);
  const typed = useStore((s) => s.query);
  const gettingModel = useStore((s) => s.model.transcribe.state === "downloading");
  const search = useSearch(typed.trim());
  const act = useJobActions();
  const view = useView();
  const grid = view === "grid";
  const Item = grid ? Tile : Entry;
  const end = useOlder(ready && !typed, all.length);
  useEscapeClears(PAGE_SEARCH);
  useDownFromSidebar();

  // Live state wins over the copy the search returned.
  const shown = search ? search.jobs.filter((j) => !hidden.has(j.id)).map((j) => jobs[j.id] ?? j) : all;

  // New results start at the top. Not on arrival: coming back keeps the place.
  const query = search?.query;
  const last = useRef(query);
  useEffect(() => {
    if (last.current === query) return;
    last.current = query;
    window.scrollTo({ top: 0 });
  }, [query]);

  let status = "";
  if (search && !search.failed) {
    const total = search.total - (search.jobs.length - shown.length);
    status = `${total} ${total === 1 ? "match" : "matches"} for “${search.query}”`;
  } else if (!search && typed.trim()) status = "Searching";

  let place = 0;
  return (
    <main onKeyDown={walk} data-library className="mx-auto w-full max-w-[40rem] px-5 pt-8 pb-24 lg:pt-16">
      <title>History</title>
      {/* The count shares the heading's line, so searching moves nothing. */}
      <div className="flex min-h-10 items-center gap-4">
        <h1 data-fallback tabIndex={-1} className="shrink-0 text-2xl outline-none focus-visible:outline-none">
          History
        </h1>
        <p role="status" dir="auto" className="min-w-0 flex-1 truncate pt-1.5 text-sm text-muted tabular-nums">
          {status}
        </p>
        {/* Made anew once the choice is known, so its marker starts there instead of sliding. */}
        <SegmentedControl key={view ? "known" : "unknown"} label="View" options={VIEWS} value={grid ? "grid" : "list"} onValueChange={setView} className="shrink-0" />
      </div>
      <SearchField
        id={PAGE_SEARCH}
        label="Search transcripts"
        placeholder="Search"
        shortcut={mac === null ? undefined : keyLabel("search", mac)}
        aria-keyshortcuts={ariaKeys("search", mac ?? false)}
        value={typed}
        onValueChange={(query) => set({ query })}
        className="mt-4 lg:hidden"
      />
      <div data-list data-grid={grid || undefined} className="-mx-2 mt-2">
        {groups(shown).map(([name, list]) => (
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
                    onAction={act}
                  />
                ))}
              </AnimatePresence>
            </ul>
          </section>
        ))}
        {search && !shown.length ? (
          <p className="px-2 pt-5 text-sm text-muted [overflow-wrap:anywhere]">{search.failed ?? `Nothing mentions “${search.query}”.`}</p>
        ) : null}
        {search && search.total > search.jobs.length ? <p className="px-2 pt-3 text-sm text-muted">These are the newest {search.jobs.length} matches.</p> : null}
        {ready && !all.length && !typed ? (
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
        {!ready && !all.length ? (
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
  );
}
