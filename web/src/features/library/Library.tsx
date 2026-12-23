"use client";

import { AnimatePresence, useReducedMotion } from "motion/react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Button, ScrollArea, SearchField, Tooltip } from "@/components/ui";
import { dayGroup } from "@/lib/format";
import { set } from "@/lib/store";
import type { Job } from "@/lib/types";
import { pasteLink } from "../shared/intake";
import { goNew } from "../shared/nav";
import { useSecure } from "../shared/media";
import { ariaKeys, keyLabel, useMac } from "../shared/shortcuts";
import { useStore } from "../shared/useStore";
import { useJobActions } from "./actions";
import { useJobs, useOlder, useSearch } from "./data";
import { Entry } from "./Entry";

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
function useEscapeClears(id: string) {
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

/** Up and Down walk the rows, from the search box too. Enter opens, as links do. */
function walk(e: ReactKeyboardEvent<HTMLDivElement>) {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
  const links = [...e.currentTarget.querySelectorAll<HTMLElement>("a[data-row]")];
  const search = e.currentTarget.querySelector<HTMLElement>("input[type=search]");
  const at = links.indexOf(e.target as HTMLElement);
  const down = e.key === "ArrowDown";
  if (at < 0 && !(down && e.target === search)) return;
  e.preventDefault();
  const next = at < 0 ? links[0] : links[at + (down ? 1 : -1)];
  (next ?? (down ? null : search))?.focus();
}

/** New, search and the list. The same in the sidebar and in the drawer. */
export function Library({ searchId, names }: { searchId: string; names: boolean }) {
  const reduced = useReducedMotion();
  const secure = useSecure();
  const mac = useMac();
  const router = useRouter();
  const path = usePathname();
  const all = useJobs();
  const jobs = useStore((s) => s.jobs);
  const hidden = useStore((s) => s.hidden);
  const ready = useStore((s) => s.ready);
  const typed = useStore((s) => s.query);
  const gettingModel = useStore((s) => s.model.transcribe.state === "downloading");
  const search = useSearch(typed.trim());
  const act = useJobActions();
  const end = useOlder(ready, all.length);
  const scroller = useRef<HTMLDivElement>(null);
  useEscapeClears(searchId);

  // Live state wins over the copy the search returned.
  const shown = search ? search.jobs.filter((j) => !hidden.has(j.id)).map((j) => jobs[j.id] ?? j) : all;

  // The open transcript is kept in view as the arrow keys move through the list.
  useEffect(() => {
    scroller.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest" });
  }, [path]);

  // New results start at the top.
  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 });
  }, [search?.query]);

  let place = 0;
  return (
    <div onKeyDown={walk} data-library className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-col gap-2 px-3">
        <Tooltip content="New transcript" shortcut={keyLabel("new", mac ?? false)} side="right">
          <Button
            data-fallback
            icon="plus"
            className="here w-full [--here-at:-0.75rem]"
            aria-current={path === "/" ? "page" : undefined}
            aria-keyshortcuts={ariaKeys("new", mac ?? false)}
            onClick={() => goNew(path, router.push)}
          >
            New transcript
          </Button>
        </Tooltip>
        <SearchField id={searchId} label="Search transcripts" placeholder="Search" shortcut={mac === null ? undefined : keyLabel("search", mac)} aria-keyshortcuts={ariaKeys("search", mac ?? false)} value={typed} onValueChange={(query) => set({ query })} />
      </div>
      <nav aria-label="Transcripts" className="flex min-h-0 flex-1 flex-col">
        <ScrollArea className="flex-1" scrollerProps={{ ref: scroller, tabIndex: -1 }}>
          <div data-list className="px-1.5 pb-4">
            {groups(shown).map(([name, list]) => (
              <section key={name} aria-label={name}>
                <h2 className="px-2 pt-4 pb-1.5 text-sm font-[650] tracking-normal text-muted">{name}</h2>
                <ul className="relative flex flex-col gap-0.5">
                  <AnimatePresence initial={false} mode="popLayout" custom={{ still: Boolean(search) || Boolean(reduced), instant: false }}>
                    {list.map((job) => (
                      <Entry
                        key={job.id}
                        job={job}
                        current={path === `/t/${job.id}`}
                        gettingModel={gettingModel}
                        place={place++}
                        names={names}
                        searching={Boolean(search)}
                        onAction={act}
                      />
                    ))}
                  </AnimatePresence>
                </ul>
              </section>
            ))}
            {search && !shown.length ? (
              <p role="status" className="px-2 pt-5 text-sm text-muted [overflow-wrap:anywhere]">
                {search.failed ?? `Nothing mentions “${search.query}”.`}
              </p>
            ) : null}
            {search && search.total > search.jobs.length ? (
              <p className="px-2 pt-3 text-sm text-muted">These are the newest {search.jobs.length} matches.</p>
            ) : null}
            {ready && !all.length && !typed ? (
              <div className="px-2 pt-5">
                <p className="text-sm text-muted">Your transcripts will collect here.</p>
                {secure ? (
                  <Button
                    icon="paste"
                    className="mt-3"
                    onClick={async () => {
                      goNew(path, router.push);
                      await pasteLink();
                    }}
                  >
                    Paste your first link
                  </Button>
                ) : null}
              </div>
            ) : null}
            {!ready && !all.length ? (
              <ul aria-hidden className="pt-10">
                {[0, 1, 2].map((i) => (
                  <li key={i} className="flex h-19 items-center gap-3 pl-2">
                    <span className="h-13 w-10 rounded-chip bg-fill" />
                    <span className="h-2.5 w-36 rounded-full bg-fill" />
                  </li>
                ))}
              </ul>
            ) : null}
            {typed ? null : <div ref={end} className="h-px" />}
          </div>
        </ScrollArea>
      </nav>
    </div>
  );
}
