"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Icon } from "@/components/icons";
import { Button, Dialog, useToast } from "@/components/ui";
import { api, toApiError } from "@/lib/api";
import { folderPath, outline } from "@/lib/folders";
import { jobName } from "@/lib/format";
import { set, upsert, type FolderPanel } from "@/lib/store";
import type { Folder } from "@/lib/types";
import { HISTORY } from "../shared/nav";
import { useStore } from "../shared/useStore";

const close = () => set({ folderPanel: null });
const quoted = (folder: Folder) => `“${folder.name}”`;

/** A name and the button that uses it. What goes wrong is said in a line that is always there. */
function NameForm({ label, start = "", action, focus = false, onSubmit }: { label: string; start?: string; action: string; focus?: boolean; onSubmit: (name: string) => Promise<void> }) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(start);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // After the dialog has put focus on itself.
  useEffect(() => {
    if (!focus) return;
    const frame = requestAnimationFrame(() => field.current?.select());
    return () => cancelAnimationFrame(frame);
  }, [focus]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!name.trim()) {
      setError("Type a name first.");
      field.current?.focus();
      return;
    }
    setBusy(true);
    try {
      await onSubmit(name.trim());
    } catch (cause) {
      const { message, hint } = toApiError(cause);
      setError(`${message} ${hint}`);
      field.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  return (
    <form noValidate onSubmit={submit} className="pb-2">
      <label htmlFor={id} className="text-sm font-[650] text-muted">
        {label}
      </label>
      <div className="mt-1.5 flex gap-2">
        <input
          ref={field}
          id={id}
          type="text"
          dir="auto"
          autoComplete="off"
          maxLength={60}
          value={name}
          aria-invalid={error ? true : undefined}
          aria-describedby={`${id}-error`}
          onChange={(e) => {
            setName(e.target.value);
            setError("");
          }}
          className="h-10 min-w-0 flex-1 rounded-control bg-fill px-3 text-base pointer-coarse:h-11"
        />
        <Button type="submit" variant="primary" loading={busy}>
          {action}
        </Button>
      </div>
      <p id={`${id}-error`} role="alert" className="mt-1.5 min-h-10 text-sm text-danger">
        {error}
      </p>
    </form>
  );
}

/** Every folder as a button, the current place ticked. */
function Places({ none, without, current, onChoose }: { none: string; without?: string; current: string | null | undefined; onChoose: (folder: Folder | null) => Promise<void> }) {
  const folders = useStore((s) => s.folders);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const choose = async (folder: Folder | null) => {
    if (busy) return;
    if ((folder?.id ?? null) === current) return close();
    setBusy(true);
    setError("");
    try {
      await onChoose(folder);
    } catch (cause) {
      const { message, hint } = toApiError(cause);
      setError(`${message} ${hint}`);
    } finally {
      setBusy(false);
    }
  };
  const places: { folder: Folder | null; depth: number }[] = [{ folder: null, depth: 0 }, ...outline(folders, without)];
  return (
    <>
      <ul className="-mx-3 flex flex-col gap-0.5">
        {places.map(({ folder, depth }) => {
          const here = (folder?.id ?? null) === current;
          return (
            <li key={folder?.id ?? "none"}>
              <button
                type="button"
                aria-pressed={here}
                onClick={() => void choose(folder)}
                style={{ paddingLeft: `${0.75 + depth * 1.25}rem` }}
                className="flex h-10 w-full cursor-pointer items-center gap-3 rounded-control pr-3 transition-transform duration-100 hover:bg-fill focus-visible:-outline-offset-2 active:scale-[0.99] pointer-coarse:h-11"
              >
                {folder ? <Icon name="folder" size={18} /> : null}
                <span dir="auto" className="min-w-0 flex-1 truncate text-left">
                  {folder?.name ?? none}
                </span>
                <Icon name="check" size={18} className={here ? "" : "invisible"} />
              </button>
            </li>
          );
        })}
      </ul>
      <p role="alert" className="min-h-5 text-sm text-danger">
        {error}
      </p>
    </>
  );
}

function Content({ panel }: { panel: FolderPanel }) {
  const router = useRouter();
  const path = usePathname();
  const { toast } = useToast();
  const folders = useStore((s) => s.folders);

  const target = useStore((s) => s.target);

  switch (panel.mode) {
    case "target": {
      const choose = async (folder: Folder | null) => {
        set({ target: folder?.id ?? null });
        close();
      };
      return (
        <div className="pb-2">
          <Places none="No folder" current={folders.some((f) => f.id === target) ? target : null} onChoose={choose} />
          <div className="mt-1 border-t border-line pt-4">
            <NameForm label="Or in a new folder" action="Create" onSubmit={async (name) => choose(await api.createFolder(name, null))} />
          </div>
        </div>
      );
    }
    case "put": {
      const { jobs, onDone } = panel;
      const [job] = jobs;
      const put = async (folder: Folder | null) => {
        if (jobs.length === 1) upsert(await api.putInFolder(job.id, folder?.id ?? null));
        else upsert(...(await api.batch(jobs.map((j) => j.id), { action: "folder", folderId: folder?.id ?? null })).jobs);
        close();
        onDone?.();
        toast({ title: folder ? `Added to ${quoted(folder)}` : "Taken out of its folder" });
        // It may have left the page it was on, and focus with it.
        setTimeout(() => {
          if (document.activeElement === document.body) document.querySelector<HTMLElement>("[data-fallback]")?.focus({ preventScroll: true });
        }, 400);
      };
      return (
        <div className="pb-2">
          <Places none="No folder" current={jobs.every((j) => j.folderId === job.folderId) ? job.folderId : undefined} onChoose={put} />
          <div className="mt-1 border-t border-line pt-4">
            <NameForm label="Or in a new folder" action="Create and add" onSubmit={async (name) => put(await api.createFolder(name, null))} />
          </div>
        </div>
      );
    }
    case "new":
      return (
        <NameForm
          focus
          label="Name"
          action="Create"
          onSubmit={async (name) => {
            await api.createFolder(name, panel.parentId);
            close();
          }}
        />
      );
    case "rename":
      return (
        <NameForm
          focus
          label="Name"
          start={panel.folder.name}
          action="Rename"
          onSubmit={async (name) => {
            await api.changeFolder(panel.folder.id, { name });
            close();
          }}
        />
      );
    case "move":
      return (
        <div className="pb-2">
          <Places
            none="Not inside a folder"
            without={panel.folder.id}
            current={panel.folder.parentId}
            onChoose={async (to) => {
              await api.changeFolder(panel.folder.id, { parentId: to?.id ?? null });
              close();
            }}
          />
        </div>
      );
    case "delete": {
      const { folder } = panel;
      const parent = folders.find((f) => f.id === folder.parentId);
      const remove = async () => {
        try {
          await api.removeFolder(folder.id);
          close();
          if (path === folderPath(folder.id)) router.push(parent ? folderPath(parent.id) : HISTORY);
          toast({ title: `Deleted the folder ${quoted(folder)}` });
        } catch (cause) {
          const { message, hint } = toApiError(cause);
          toast({ title: message, description: hint, tone: "danger" });
        }
      };
      return (
        <div className="flex flex-wrap justify-end gap-2 pt-2 pb-4">
          <Button onClick={close}>Keep it</Button>
          <Button variant="danger" icon="trash" onClick={() => void remove()}>
            Delete folder
          </Button>
        </div>
      );
    }
  }
}

function words(panel: FolderPanel, folders: readonly Folder[]): { title: string; description?: string } {
  const named = (id: string | null) => folders.find((f) => f.id === id);
  if (panel.mode === "put") {
    const { jobs } = panel;
    return {
      title: jobs.some((job) => job.folderId) ? "Move to a folder" : "Add to a folder",
      description: jobs.length === 1 ? jobName(jobs[0]) : `${jobs.length} transcripts`,
    };
  }
  if (panel.mode === "target") return { title: "Folder for new transcripts" };
  if (panel.mode === "new") {
    const parent = named(panel.parentId);
    return { title: parent ? `New folder in ${quoted(parent)}` : "New folder" };
  }
  const { folder } = panel;
  if (panel.mode === "rename") return { title: `Rename ${quoted(folder)}` };
  if (panel.mode === "move") return { title: `Move ${quoted(folder)}`, description: "Choose where it goes. Everything inside goes with it." };
  const parent = named(folder.parentId);
  return {
    title: `Delete ${quoted(folder)}?`,
    description: `Only the folder goes. Transcripts and folders inside it ${parent ? `move to ${quoted(parent)}` : "stay in your library"}.`,
  };
}

/** Everything done with folders happens in this one dialog. */
export function FolderDialog() {
  const panel = useStore((s) => s.folderPanel);
  const folders = useStore((s) => s.folders);
  // Kept while the dialog fades out, so it does not empty before it is gone.
  const [shown, setShown] = useState<{ panel: FolderPanel; words: ReturnType<typeof words> } | null>(null);
  if (panel && shown?.panel !== panel) setShown({ panel, words: words(panel, folders) });
  return (
    <Dialog
      open={Boolean(panel)}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={shown?.words.title ?? "Folder"}
      description={shown?.words.description ? <span className="line-clamp-2 [overflow-wrap:anywhere]">{shown.words.description}</span> : undefined}
    >
      {shown ? <Content panel={shown.panel} /> : null}
    </Dialog>
  );
}
