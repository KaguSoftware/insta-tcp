"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, type KeyboardEvent, type MouseEvent } from "react";
import { Icon, type IconName } from "@/components/icons";
import { Button, IconButton, ScrollArea, SearchField, Tooltip } from "@/components/ui";
import { Sheet } from "@/components/ui/Sheet";
import { getState, set } from "@/lib/store";
import { FolderList } from "../folders/FolderList";
import { useStats } from "../library/stats";
import { useEscapeClears } from "../library/Library";
import { CatHead } from "./CatHead";
import { goNew, goSearch, HIGHLIGHTS, HISTORY, HOME, NEW, setRail, SIDE_SEARCH, UNSORTED } from "./nav";
import { Restart } from "./Restart";
import { Settings } from "./Settings";
import { ariaKeys, keyLabel, useMac } from "./shortcuts";
import { useStore } from "./useStore";

const PAGES: { href: string; icon: IconName; label: string }[] = [
  { href: HOME, icon: "home", label: "Dashboard" },
  { href: NEW, icon: "plus", label: "New" },
  { href: HISTORY, icon: "history", label: "History" },
  { href: HIGHLIGHTS, icon: "highlight", label: "Highlights" },
  { href: UNSORTED, icon: "unsorted", label: "Unsorted" },
];

/** The pages, as words beside icons or as icons alone. */
function Pages({ compact = false }: { compact?: boolean }) {
  const router = useRouter();
  const path = usePathname();
  const mac = useMac();
  const unsorted = useStats()?.unsorted ?? 0;
  const foldered = useStore((s) => s.folders.length > 0);
  // Decided by the folders alone, which arrive with the list below, so the totals never push it down.
  const pages = PAGES.filter(({ href }) => href !== UNSORTED || foldered);

  const open = (e: MouseEvent, href: string) => {
    // A new tab or window is the browser's business.
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    set({ drawer: false });
    if (href !== NEW) return;
    // New also puts the cursor in the field, including when already there.
    e.preventDefault();
    goNew(path, router.push);
  };

  return (
    <nav aria-label="Pages" className={compact ? "" : "px-3"}>
      <ul className="flex flex-col gap-1">
        {pages.map(({ href, icon, label }) => {
          const count = href === UNSORTED && unsorted ? unsorted : null;
          const link = (
            <Link
              href={href}
              aria-label={compact ? (count ? `${label}, ${count}` : label) : undefined}
              aria-current={path === href ? "page" : undefined}
              aria-keyshortcuts={href === NEW ? ariaKeys("new", mac ?? false) : undefined}
              onClick={(e) => open(e, href)}
              className={`here relative flex items-center rounded-control font-medium transition-transform duration-100 hover:bg-fill active:scale-[0.97] ${
                compact ? "size-10 justify-center [--here-at:-0.5rem] pointer-coarse:size-11" : "h-10 gap-3 px-3 [--here-at:-0.5rem] pointer-coarse:h-11"
              }`}
            >
              <Icon name={icon} />
              {compact ? null : label}
              {/* Its space is kept for when the number is known. */}
              {!compact && href === UNSORTED ? <span className="ml-auto min-w-8 text-right text-xs font-normal text-muted tabular-nums">{count}</span> : null}
            </Link>
          );
          const keys = href === NEW && mac !== null ? keyLabel("new", mac) : undefined;
          return (
            <li key={href}>
              {compact || href === NEW ? (
                <Tooltip content={href === NEW ? "New transcript" : count ? `${label}, ${count}` : label} shortcut={keys} side="right">
                  {link}
                </Tooltip>
              ) : (
                link
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** Shortcuts, phone and settings: a row, or a stack in the rail. */
function Foot({ compact = false }: { compact?: boolean }) {
  const remote = useStore((s) => s.remote);
  const mac = useMac() ?? false;
  const side = compact ? "right" : "top";
  return (
    <div className={compact ? "flex flex-col items-center gap-1" : "flex shrink-0 items-center gap-1 border-t border-line px-3 py-2"}>
      <IconButton
        icon="keyboard"
        label="Keyboard shortcuts"
        shortcut={keyLabel("help", mac)}
        tooltipSide={side}
        aria-haspopup="dialog"
        aria-keyshortcuts={ariaKeys("help", mac)}
        className="pointer-coarse:hidden"
        onClick={() => set({ drawer: false, panel: "shortcuts" })}
      />
      {remote === "yes" ? (
        <IconButton icon="phone" label="Use on your phone" tooltipSide={side} aria-haspopup="dialog" onClick={() => set({ drawer: false, panel: "phone" })} />
      ) : null}
      <Settings />
    </div>
  );
}

/** Typing here searches: the results are on the History page, so it opens while the cursor stays put. */
function SideSearch() {
  const router = useRouter();
  const path = usePathname();
  const mac = useMac();
  const query = useStore((s) => s.query);
  // Set from the first letter until the page has arrived, so it is asked for once.
  const going = useRef(false);
  useEffect(() => {
    going.current = false;
  }, [path]);
  useEscapeClears(SIDE_SEARCH);

  const down = (e: KeyboardEvent) => {
    if (e.key !== "ArrowDown" || e.altKey || e.ctrlKey || e.metaKey) return;
    const row = document.querySelector<HTMLElement>("main a[data-row]");
    if (!row) return;
    e.preventDefault();
    row.focus();
  };

  return (
    <SearchField
      id={SIDE_SEARCH}
      label="Search transcripts"
      placeholder="Search"
      shortcut={mac === null ? undefined : keyLabel("search", mac)}
      aria-keyshortcuts={ariaKeys("search", mac ?? false)}
      value={query}
      onKeyDown={down}
      onValueChange={(next) => {
        set({ query: next });
        if (!next || path === HISTORY || going.current) return;
        going.current = true;
        router.push(HISTORY);
      }}
    />
  );
}

export function Sidebar() {
  const router = useRouter();
  const path = usePathname();
  const mac = useMac();
  const keys = (name: "sidebar" | "search") => (mac === null ? undefined : keyLabel(name, mac));
  return (
    <aside data-sidebar aria-label="Sidebar" className="sticky top-[var(--titlebar)] hidden h-[calc(100dvh-var(--titlebar))] min-w-0 border-r border-line bg-ground lg:block">
      <div className="side-full flex flex-col">
        <div className="flex shrink-0 items-center justify-between gap-2 px-2 py-2">
          <Link href={HOME} className="flex h-11 min-w-0 items-center gap-2.5 rounded-control px-2 font-[650] tracking-tight">
            <CatHead />
            insa-url
          </Link>
          <IconButton
            id="side-collapse"
            icon="sidebar"
            label="Collapse sidebar"
            tooltipSide="right"
            shortcut={keys("sidebar")}
            aria-keyshortcuts={ariaKeys("sidebar", mac ?? false)}
            onClick={() => setRail(true)}
          />
        </div>
        <div className="flex shrink-0 flex-col px-3 pb-3">
          <SideSearch />
        </div>
        <Pages />
        <ScrollArea className="mt-3 flex-1" scrollerProps={{ tabIndex: -1 }}>
          <FolderList />
        </ScrollArea>
        <div className="px-3 py-2">
          <Restart />
        </div>
        <Foot />
      </div>
      <div className="side-rail flex flex-col items-center gap-1 px-1.5 py-2">
        <Link href={HOME} aria-label="insa-url, home" className="grid size-11 shrink-0 place-items-center rounded-control">
          <CatHead />
        </Link>
        <IconButton
          id="side-expand"
          icon="sidebar"
          label="Show the sidebar"
          tooltipSide="right"
          shortcut={keys("sidebar")}
          aria-keyshortcuts={ariaKeys("sidebar", mac ?? false)}
          onClick={() => setRail(false)}
        />
        <IconButton icon="search" label="Search" tooltipSide="right" shortcut={keys("search")} onClick={() => goSearch(path, router.push)} />
        <Pages compact />
        <IconButton
          icon="folder"
          label="Folders"
          tooltipSide="right"
          className={path.startsWith("/f/") ? "bg-fill" : ""}
          onClick={() => setRail(false)}
        />
        <div className="mt-auto flex flex-col items-center gap-1">
          <Restart compact />
          <Foot compact />
        </div>
      </div>
    </aside>
  );
}

export function TopBar() {
  const router = useRouter();
  const path = usePathname();
  const open = useStore((s) => s.drawer);
  // Refused phone management is how a phone is told apart from the computer.
  const phone = useStore((s) => s.remote === "no");

  // Going back or forward leaves the drawer behind, and so does a window wide enough for the sidebar.
  useEffect(() => {
    const close = () => getState().drawer && set({ drawer: false });
    const wide = matchMedia("(min-width: 64rem)");
    addEventListener("popstate", close);
    wide.addEventListener("change", close);
    return () => {
      removeEventListener("popstate", close);
      wide.removeEventListener("change", close);
    };
  }, []);

  return (
    <>
      <header data-topbar className="sticky top-[var(--titlebar)] z-40 border-b border-line bg-ground pt-[env(safe-area-inset-top)] lg:hidden">
        <div className="grid h-14 grid-cols-[1fr_auto_1fr] items-center gap-2 pr-[max(0.75rem,env(safe-area-inset-right))] pl-[max(0.75rem,env(safe-area-inset-left))]">
          <Button icon="menu" className="justify-self-start" aria-expanded={open} aria-haspopup="dialog" onClick={() => set({ drawer: true })}>
            Menu
          </Button>
          <Link href={HOME} aria-label="insa-url, home" className="grid size-11 place-items-center rounded-control">
            <CatHead size={30} />
          </Link>
          <Button icon="plus" className="here here-flat justify-self-end" aria-current={path === NEW ? "page" : undefined} onClick={() => goNew(path, router.push)}>
            New
          </Button>
        </div>
      </header>
      <Sheet side="left" flush title="Menu" open={open} onOpenChange={(drawer) => set({ drawer })}>
        <Pages />
        <ScrollArea className="mt-3 flex-1" scrollerProps={{ tabIndex: -1 }}>
          <FolderList />
        </ScrollArea>
        <div className="px-3 py-2">
          <Restart />
          {phone ? (
            <Link href="/share" onClick={() => set({ drawer: false })} className="flex h-11 items-center gap-3 rounded-control px-3 font-medium hover:bg-fill">
              <Icon name="export" />
              Send from Instagram
            </Link>
          ) : null}
        </div>
        <Foot />
      </Sheet>
    </>
  );
}
