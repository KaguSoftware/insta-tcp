"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { memo, useState, ViewTransition, type ReactNode, type Ref } from "react";
import { motion, useReducedMotion, type Variants } from "motion/react";
import { Icon } from "@/components/icons";
import { IconButton, Menu, spring, type MenuItem } from "@/components/ui";
import { api } from "@/lib/api";
import { clock, jobName, percent } from "@/lib/format";
import { slideCount } from "@/lib/slides";
import { isSending, set } from "@/lib/store";
import type { Job } from "@/lib/types";
import { Bar } from "../shared/Bar";
import { useStore } from "../shared/useStore";
import { usePrefetch } from "../transcript/cache";
import { useFail, type Action } from "./actions";
import { pinItem, usedItem } from "./marks";

export const isRunning = (job: Job) => job.status === "queued" || job.status === "downloading" || job.status === "transcribing";

export function stageName(job: Job, gettingModel: boolean): string {
  if (job.status === "queued") return "Waiting";
  // Slides are read with a model that comes with the app.
  if (gettingModel && !job.slides) return "Getting the speech model";
  const stage = job.status === "downloading" ? (job.slides ? "Getting the slides" : "Downloading") : job.slides ? "Reading" : "Listening";
  return `${stage} ${percent(job.progress) ?? ""}`;
}

/**
 * The cover, in a box that is there whether or not the picture arrives. Lists take a
 * small copy; the transcript's own page takes the `original`.
 */
export function Cover({ job, original = false }: { job: Job; original?: boolean }) {
  // Which files failed: a picture written again gets another try.
  const [broken, setBroken] = useState<string | null>(null);
  return (
    <span aria-hidden className="relative grid h-13 w-10 shrink-0 place-items-center overflow-hidden rounded-chip bg-fill text-muted">
      <Icon name={job.status === "error" ? "warning" : job.slides ? "images" : job.kind === "file" ? "volume" : "play"} size={16} />
      {job.hasThumbnail && broken !== job.mediaKey ? (
        // A local file from the worker; next/image would add nothing.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={api.coverUrl(job.id, job.mediaKey, !original)}
          alt=""
          width={40}
          height={52}
          loading={original ? "eager" : "lazy"}
          decoding="async"
          onError={() => setBroken(job.mediaKey)}
          className="absolute inset-0 size-full object-cover"
        />
      ) : null}
    </span>
  );
}

/** Pinned and used, quietly, with words for a screen reader. */
function Marked({ job }: { job: Job }) {
  return (
    <>
      {job.pinnedAt ? (
        <span className="flex shrink-0 items-center">
          <Icon name="pin" size={13} />
          <span className="sr-only">Pinned</span>
        </span>
      ) : null}
      {job.usedAt ? (
        <span className="flex shrink-0 items-center">
          <Icon name="used" size={13} />
          <span className="sr-only">Used</span>
        </span>
      ) : null}
    </>
  );
}

export function Details(props: { job: Job; gettingModel: boolean }) {
  return (
    <>
      <Marked job={props.job} />
      <Facts {...props} />
    </>
  );
}

function Facts({ job, gettingModel }: { job: Job; gettingModel: boolean }) {
  // On the folder's own page its name is already at the top.
  const inside = usePathname().startsWith("/f/");
  const folder = useStore((s) => (job.folderId && !inside ? s.folders.find((f) => f.id === job.folderId) : undefined));
  if (isRunning(job)) return <span className="truncate">{stageName(job, gettingModel)}</span>;
  if (job.status === "error") return <span className="text-danger">Failed</span>;
  if (job.status === "cancelled") return <span>Cancelled</span>;
  if (job.translation === "queued" || job.translation === "running") return <span>Translating</span>;
  const author = job.author?.replace(/^@/, "") ?? (job.kind === "file" ? "From a file" : null);
  return (
    <>
      {author ? <span className="truncate">{author}</span> : null}
      {job.slides ? <span className="shrink-0">{slideCount(job.slides)}</span> : null}
      {job.duration !== null ? <span className="shrink-0">{clock(job.duration)}</span> : null}
      {folder ? (
        <span className="flex min-w-0 items-center gap-1">
          <Icon name="folder" size={14} />
          <span dir="auto" className="truncate">
            {folder.name}
          </span>
        </span>
      ) : null}
    </>
  );
}

/** Rows brought back by Undo, which arrive like new ones. */
export const returned = new Set<string>();

/** A cover or title that travels to the transcript's header and back. */
export function Travels({ name, as = "morph", when, children }: { name: string; as?: string; when: boolean; children: ReactNode }) {
  return when ? (
    <ViewTransition name={name} share={{ "nav-prev": "none", "nav-next": "none", default: as }} default="none">
      {children}
    </ViewTransition>
  ) : (
    children
  );
}

// `custom` is true where rows must not move: search results, and reduced motion.
export const rows: Variants = {
  arriving: { opacity: 0, y: -10, scale: 0.94 },
  // An arriving row shows once the others have mostly made room, so two titles never overlap.
  here: { opacity: 1, y: 0, scale: 1, transition: { ...spring.settle, opacity: { delay: 0.1, duration: 0.2 } } },
  gone: ({ still, instant }: { still: boolean; instant: boolean }) =>
    instant ? { opacity: 0, transition: { duration: 0 } } : still ? { opacity: 0, transition: { duration: 0.12 } } : { opacity: 0, x: -16 },
};

export type EntryProps = {
  ref?: Ref<HTMLLIElement>;
  /** Its place in the list, so it is only measured when that changes. */
  place: number;
  /** This list is the one whose covers and titles may travel to a page. */
  names: boolean;
  /** Search results: replaced outright. */
  searching?: boolean;
  /** Selecting several: a click picks the entry instead of opening it. */
  selecting?: boolean;
  picked?: boolean;
  job: Job;
  current: boolean;
  gettingModel: boolean;
  onAction: (job: Job, action: Action, from: HTMLElement | null) => void;
};

/** Opens the folder dialog for a transcript. */
export const folderItem = (job: Job): MenuItem => ({
  label: job.folderId ? "Move to folder" : "Add to folder",
  icon: "folder",
  opens: true,
  onSelect: () => set({ folderPanel: { mode: "put", jobs: [job] } }),
});

/** What can be done with an entry, the same in every view. */
export function entryMenu(job: Job, act: (action: Action) => () => void, fail: (cause: unknown) => void): MenuItem[] {
  const failed = job.status === "error" || job.status === "cancelled";
  return [
    ...(job.status === "done" ? [{ label: "Copy text", icon: "copy" as const, onSelect: act("copy") }] : []),
    ...(job.url ? [{ label: "Open original", icon: "link" as const, onSelect: act("open") }] : []),
    folderItem(job),
    pinItem(job, fail),
    ...(job.status === "done" || job.usedAt ? [usedItem(job, fail)] : []),
    ...(failed ? [{ label: "Retry", icon: "retry" as const, onSelect: act("retry") }] : []),
    ...(isRunning(job) ? [{ label: "Cancel", icon: "stop" as const, onSelect: act("cancel") }] : []),
    "separator",
    { label: "Delete", icon: "trash", danger: true, onSelect: act("delete") },
  ];
}

/** The mark of a selected entry, in a box that is there either way. */
export function Tick({ on }: { on: boolean }) {
  return (
    <span className={`grid size-5 place-items-center rounded-full ${on ? "bg-action text-on-action" : "border-2 border-muted"}`}>
      {on ? <Icon name="check" size={14} /> : null}
    </span>
  );
}

export const Entry = memo(function Entry({ ref, job, current, gettingModel, place, names, searching = false, selecting = false, picked = false, onAction }: EntryProps) {
  const reduced = useReducedMotion();
  // The current page already has the name on its header.
  const travels = names && !current && !isSending(job);
  const still = searching || Boolean(reduced);
  const custom = { still, instant: isSending(job) };
  const [item, setItem] = useState<HTMLLIElement | null>(null);
  const ahead = usePrefetch(job);
  const name = jobName(job);
  const running = isRunning(job);
  const act = (action: Action) => () => onAction(job, action, item?.closest<HTMLElement>("[data-list]") ?? null);
  const fail = useFail();
  const menu = entryMenu(job, act, fail);
  const title = (
    <span dir="auto" className="line-clamp-2 text-left font-read text-base leading-[1.3] font-medium text-text [overflow-wrap:anywhere]">
      {name}
    </span>
  );

  return (
    // Every row is the same height, so a title or cover arriving moves nothing.
    <motion.li
      ref={(node) => {
        setItem(node);
        if (typeof ref === "function") return ref(node);
        if (ref) ref.current = node;
      }}
      layout={still ? false : "position"}
      layoutDependency={place}
      data-item={isSending(job) ? undefined : job.id}
      variants={rows}
      custom={custom}
      initial={!still && (isSending(job) || returned.has(job.id)) ? "arriving" : false}
      animate="here"
      exit="gone"
      transition={spring.settle}
      onAnimationComplete={() => returned.delete(job.id)}
      className="[contain-intrinsic-size:auto_5.25rem] [content-visibility:auto]"
    >
      <div
        className={`here relative flex h-21 items-center gap-3.5 rounded-control py-1 pr-1 pl-2 ${current || picked ? "bg-fill" : "hover:bg-[color-mix(in_oklab,var(--fill)_55%,transparent)]"}`}
        data-here={current || undefined}
        {...ahead}
      >
        <Travels name={`cover-${job.id}`} when={travels}>
          <Cover job={job} />
        </Travels>
        <div className="min-w-0 flex-1">
          {isSending(job) ? (
            <span data-row={job.id}>{title}</span>
          ) : (
            <Link
              href={`/t/${job.id}`}
              data-row={job.id}
              aria-current={current && !selecting ? "page" : undefined}
              role={selecting ? "checkbox" : undefined}
              aria-checked={selecting ? picked : undefined}
              onClick={() => set({ drawer: false })}
              // The whole row is the link; the more button sits above it.
              className="block outline-none after:absolute after:inset-0 after:rounded-control focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-focus"
            >
              <Travels name={`title-${job.id}`} as="morph-title" when={travels}>
                {title}
              </Travels>
            </Link>
          )}
          <p className="mt-1 flex min-w-0 gap-2.5 text-xs text-muted tabular-nums">
            <Details job={job} gettingModel={gettingModel} />
          </p>
        </div>
        {isSending(job) ? (
          <span className="size-8 shrink-0 pointer-coarse:size-11" />
        ) : selecting ? (
          <span aria-hidden className="grid size-8 shrink-0 place-items-center pointer-coarse:size-11">
            <Tick on={picked} />
          </span>
        ) : (
          <Menu trigger={<IconButton icon="more" size="sm" label={`More for ${name}`} className="relative z-10" />} items={menu} />
        )}
        {running ? (
          <Bar value={job.progress ?? 0} className="absolute right-2 bottom-0.5 left-15" />
        ) : null}
      </div>
    </motion.li>
  );
});
