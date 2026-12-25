"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { PageScrollbar, ToastProvider, TooltipProvider } from "@/components/ui";
import { getState, set } from "@/lib/store";
import { addFiles } from "./intake";
import { Sidebar, TopBar } from "./Frame";
import { useSecure } from "./media";
import { goNew, HIGHLIGHTS, HISTORY, HOME, NEW, UNSORTED } from "./nav";
import { useSystemTheme } from "./Reading";
import { useUpdates } from "./useUpdates";
import { useAddLinks } from "./useAddLinks";
import { useStore } from "./useStore";
import { api, ApiFailure } from "@/lib/api";
import { postLinks } from "@/lib/format";
import { FolderDialog } from "../folders/FolderDialog";
import { Keys } from "./Keys";
import { PhoneDialog } from "./PhoneDialog";
import { ShortcutsDialog } from "./ShortcutsDialog";
import "./motion.css";
import "./shell.css";

/** Accepts files and links dropped anywhere in the window. */
function useDrop() {
  const router = useRouter();
  const [over, setOver] = useState(false);
  useEffect(() => {
    let depth = 0;
    const wanted = (e: DragEvent) => {
      const types = e.dataTransfer?.types ?? [];
      return types.includes("Files") || types.includes("text/uri-list");
    };
    const enter = (e: DragEvent) => {
      if (!wanted(e)) return;
      e.preventDefault();
      depth += 1;
      setOver(true);
    };
    const move = (e: DragEvent) => {
      if (wanted(e)) e.preventDefault();
    };
    const leave = (e: DragEvent) => {
      if (!wanted(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setOver(false);
    };
    const drop = (e: DragEvent) => {
      depth = 0;
      setOver(false);
      if (!wanted(e) || !e.dataTransfer) return;
      e.preventDefault();
      const files = [...e.dataTransfer.files];
      if (files.length) {
        if (location.pathname !== NEW) router.push(NEW);
        void addFiles(files).then((id) => id && router.push(`/t/${id}`));
        return;
      }
      const dropped = e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text/plain");
      if (!dropped) return;
      // Only the links of a dragged message; anything else is left for Transcribe to explain.
      const text = postLinks(dropped).join("\n") || dropped;
      const { draft } = getState();
      set({ draft: draft.trim() ? `${draft.trim()}\n${text.trim()}` : text.trim(), notice: null });
      if (location.pathname !== NEW) router.push(NEW);
    };
    const events = { dragenter: enter, dragover: move, dragleave: leave, drop } as const;
    for (const [name, fn] of Object.entries(events)) window.addEventListener(name, fn as EventListener);
    return () => {
      for (const [name, fn] of Object.entries(events)) window.removeEventListener(name, fn as EventListener);
    };
  }, [router]);
  return over;
}

const PLACES = [HOME, NEW, HISTORY, UNSORTED, HIGHLIGHTS];

/** The desktop app asks for a page: from its tray, its menu or a notification. Inside the toasts, for what adding says. */
function ShellPaths() {
  const router = useRouter();
  const add = useAddLinks();
  useEffect(
    () =>
      window.insa?.onOpen((path) => {
        // Only the shell can ask for this: a page loaded with the same address merely fills the field.
        const link = path.startsWith(`${NEW}?`) ? new URLSearchParams(path.slice(NEW.length + 1)).get("link") : null;
        if (!link && !PLACES.includes(path) && !/^\/t\/[0-9a-f]+$/i.test(path)) return;
        set({ drawer: false, panel: null });
        if (path === NEW || link) goNew(location.pathname, router.push);
        else if (path !== location.pathname) router.push(path);
        const urls = link ? postLinks(link).slice(0, 1) : [];
        // It was copied outside the app, so it belongs to no folder here.
        if (urls.length) void add(urls, { keepDraft: true, folderId: null });
      }),
    [router, add],
  );
  return null;
}

/** New links go into the folder the user came from. New keeps what is chosen there. */
function useTargetFolder() {
  const path = usePathname();
  useEffect(() => {
    if (path !== NEW) set({ target: /^\/f\/([^/]+)/.exec(path)?.[1] ?? null });
  }, [path]);
}

/** Whether phone access can be managed from here. A phone is told 403 and never sees the entry. */
function useRemoteCheck(ready: boolean) {
  useEffect(() => {
    if (!ready || getState().remote !== "unknown") return;
    api.remote().then(
      () => set({ remote: "yes" }),
      (cause) => {
        // A phone is refused. Any other trouble keeps the entry, and the dialog says what is wrong.
        if (cause instanceof ApiFailure && cause.error.code !== "network") set({ remote: cause.error.code === "forbidden" ? "no" : "yes" });
      },
    );
  }, [ready]);
}

/** Inside the toasts, so it can report a failed install. */
function Updates() {
  useUpdates();
  return null;
}

export function Shell({ children }: { children: ReactNode }) {
  const lost = useStore((s) => s.lost);
  const over = useDrop();
  const secure = useSecure();
  // Only the desktop app closes itself to update, so only it says so.
  const installing = useStore((s) => s.update?.state === "installing" && Boolean(window.insa));
  useTargetFolder();
  useRemoteCheck(useStore((s) => s.ready));
  useSystemTheme();
  return (
    <TooltipProvider>
      <ToastProvider>
        <a
          href="#content"
          data-skip
          className="fixed top-[calc(var(--titlebar)+0.5rem)] left-2 z-[95] -translate-y-24 rounded-control bg-action px-4 py-2.5 text-sm font-medium text-on-action focus:translate-y-0"
        >
          Skip to content
        </a>
        <div className="frame">
          <Sidebar />
          <div className="min-w-0">
            <TopBar />
            <div id="content" tabIndex={-1} className="outline-none focus-visible:outline-none">
              {children}
            </div>
          </div>
        </div>
        <p role="status" className="pointer-events-none fixed right-0 bottom-3 left-[var(--sidebar)] z-30 text-center text-sm text-muted">
          {installing ? (
            // On its own ground, so it stays readable over whatever is under it until the app quits.
            <span className="rounded-control bg-surface px-3 py-2 text-text shadow-lift">Installing the update. insa-url will close and open again.</span>
          ) : lost ? (
            secure ? (
              "Reconnecting"
            ) : (
              "Not connected to your PC. Reconnecting"
            )
          ) : (
            ""
          )}
        </p>
        <div
          aria-hidden
          className={`pointer-events-none fixed inset-0 z-[90] grid place-items-center bg-ground/95 text-lg text-text transition-opacity duration-150 ${over ? "opacity-100" : "opacity-0"}`}
        >
          Drop to transcribe
        </div>
        <Keys />
        <Updates />
        <ShellPaths />
        <ShortcutsDialog />
        <PhoneDialog />
        <FolderDialog />
        <PageScrollbar />
      </ToastProvider>
    </TooltipProvider>
  );
}
