"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { getState, isSending, newestFirst, set } from "@/lib/store";
import { goNew, goSearch, toggleSidebar } from "./nav";
import { useShortcut } from "./shortcuts";

/** The keys that work everywhere. Renders nothing. */
export function Keys() {
  const router = useRouter();
  const path = usePathname();
  // Where the last Alt arrow is heading. The path lags while a page is still sliding in.
  const going = useRef<{ to: string; at: number } | null>(null);
  useEffect(() => {
    if (path === going.current?.to) going.current = null;
  }, [path]);

  /** The transcript above (-1) or below (+1) this one in the library. */
  const step = (by: -1 | 1) => {
    const { jobs, hidden } = getState();
    const list = Object.values(jobs)
      .filter((job) => !hidden.has(job.id) && !isSending(job))
      .sort(newestFirst);
    const last = going.current;
    // Presses in quick succession count from where the one before is going.
    const here = last && path !== last.to && performance.now() - last.at < 1500 ? last.to : path;
    const at = list.findIndex((job) => here === `/t/${job.id}`);
    // From anywhere else, Down opens the newest.
    const next = at < 0 ? (by > 0 ? list[0] : undefined) : list[at + by];
    if (!next) return;
    going.current = { to: `/t/${next.id}`, at: performance.now() };
    router.push(going.current.to, { transitionTypes: [by < 0 ? "nav-prev" : "nav-next"] });
  };

  useShortcut("search", () => goSearch(path, router.push));
  useShortcut("new", () => goNew(path, router.push));
  useShortcut("sidebar", toggleSidebar);
  useShortcut("previous", () => step(-1));
  useShortcut("next", () => step(1));
  useShortcut("help", () => set({ panel: "shortcuts" }));
  return null;
}
