"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { Icon } from "@/components/icons";
import { Button, IconButton, Tooltip } from "@/components/ui";
import { Sheet } from "@/components/ui/Sheet";
import { getState, set } from "@/lib/store";
import { Library } from "../library/Library";
import { CatHead } from "./CatHead";
import { useWide } from "./media";
import { DRAWER_SEARCH, goNew, goSearch, setRail, SIDE_SEARCH } from "./nav";
import { Reading } from "./Reading";
import { ariaKeys, keyLabel, useMac } from "./shortcuts";
import { useStore } from "./useStore";

function Brand() {
  return (
    <Link href="/" onClick={() => set({ drawer: false })} className="flex h-11 min-w-0 items-center gap-2.5 rounded-control px-2 font-[650] tracking-tight">
      <CatHead />
      insa-url
    </Link>
  );
}

/** Settings sit at the foot. Text size moves to the toolbar on a transcript. */
function Foot() {
  const path = usePathname();
  const remote = useStore((s) => s.remote);
  const mac = useMac() ?? false;
  return (
    <div className="flex shrink-0 flex-col gap-1 border-t border-line px-3 py-2">
      {remote === "yes" ? (
        <Button variant="quiet" icon="phone" className="w-full justify-start!" aria-haspopup="dialog" onClick={() => set({ drawer: false, panel: "phone" })}>
          Use on your phone
        </Button>
      ) : null}
      <div className="flex items-center gap-2">
        <Tooltip content="All shortcuts" shortcut={keyLabel("help", mac)}>
          <Button
            variant="quiet"
            icon="keyboard"
            className="min-w-0 flex-1 justify-start! pointer-coarse:hidden"
            aria-haspopup="dialog"
            aria-keyshortcuts={ariaKeys("help", mac)}
            onClick={() => set({ drawer: false, panel: "shortcuts" })}
          >
            Keyboard shortcuts
          </Button>
        </Tooltip>
        {path.startsWith("/t/") ? null : <Reading />}
      </div>
    </div>
  );
}

const rail =
  "flex w-full flex-col items-center gap-1 rounded-control py-2.5 text-xs text-muted transition-transform duration-100 hover:bg-fill hover:text-text active:scale-[0.97]";

export function Sidebar() {
  const router = useRouter();
  const path = usePathname();
  const wide = useWide();
  const mac = useMac();
  const keys = (name: "sidebar" | "new" | "search") => (mac === null ? undefined : keyLabel(name, mac));
  return (
    <aside data-sidebar aria-label="Library" className="sticky top-0 hidden h-dvh min-w-0 border-r border-line bg-ground lg:block">
      <div className="side-full flex flex-col">
        <div className="flex shrink-0 items-center justify-between gap-2 px-2 py-2">
          <Brand />
          <IconButton
            id="side-collapse"
            icon="chevron"
            label="Collapse sidebar"
            tooltipSide="right"
            shortcut={keys("sidebar")}
            aria-keyshortcuts={ariaKeys("sidebar", mac ?? false)}
            onClick={() => setRail(true)}
            className="[&_svg]:rotate-90"
          />
        </div>
        <Library searchId={SIDE_SEARCH} names={wide} />
        <Foot />
      </div>
      <div className="side-rail flex flex-col items-center gap-2 px-1.5 py-2">
        <Link href="/" aria-label="insa-url, home" className="grid size-11 place-items-center rounded-control">
          <CatHead />
        </Link>
        <Tooltip content="Show the sidebar" shortcut={keys("sidebar")} side="right">
          <button type="button" id="side-expand" className={`${rail} mt-1`} aria-keyshortcuts={ariaKeys("sidebar", mac ?? false)} onClick={() => setRail(false)}>
            <Icon name="library" />
            Library
          </button>
        </Tooltip>
        <Tooltip content="New transcript" shortcut={keys("new")} side="right">
          <button type="button" className={`here relative ${rail} [--here-at:-0.375rem]`} aria-current={path === "/" ? "page" : undefined} onClick={() => goNew(path, router.push)}>
            <Icon name="plus" />
            New
          </button>
        </Tooltip>
        <Tooltip content="Search" shortcut={keys("search")} side="right">
          <button type="button" className={rail} onClick={goSearch}>
            <Icon name="search" />
            Search
          </button>
        </Tooltip>
        <div className="mt-auto">{path.startsWith("/t/") ? null : <Reading />}</div>
      </div>
    </aside>
  );
}

export function TopBar() {
  const router = useRouter();
  const path = usePathname();
  const open = useStore((s) => s.drawer);
  const wide = useWide();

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
      <header className="sticky top-0 z-40 border-b border-line bg-ground pt-[env(safe-area-inset-top)] lg:hidden">
        <div className="grid h-14 grid-cols-[1fr_auto_1fr] items-center gap-2 pr-[max(0.75rem,env(safe-area-inset-right))] pl-[max(0.75rem,env(safe-area-inset-left))]">
          <Button icon="library" className="justify-self-start" aria-expanded={open} aria-haspopup="dialog" onClick={() => set({ drawer: true })}>
            Library
          </Button>
          <Link href="/" aria-label="insa-url, home" className="grid size-11 place-items-center rounded-control">
            <CatHead size={30} />
          </Link>
          <Button icon="plus" className="here here-flat justify-self-end" aria-current={path === "/" ? "page" : undefined} onClick={() => goNew(path, router.push)}>
            New
          </Button>
        </div>
      </header>
      <Sheet side="left" flush title="Library" open={open} onOpenChange={(drawer) => set({ drawer })}>
        <Library searchId={DRAWER_SEARCH} names={!wide && open} />
        <Foot />
      </Sheet>
    </>
  );
}
