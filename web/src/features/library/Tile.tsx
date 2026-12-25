"use client";

import Link from "next/link";
import { memo, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { Icon } from "@/components/icons";
import { IconButton, Menu, spring } from "@/components/ui";
import { api } from "@/lib/api";
import { jobName } from "@/lib/format";
import { isSending } from "@/lib/store";
import { Bar } from "../shared/Bar";
import { usePrefetch } from "../transcript/cache";
import { useFail, type Action } from "./actions";
import { Details, entryMenu, isRunning, returned, rows, Tick, Travels, type EntryProps } from "./Entry";

/** An entry in the grid: its cover, with the title over the foot of the picture. */
export const Tile = memo(function Tile({ ref, job, gettingModel, place, names, searching = false, selecting = false, picked = false, onAction }: EntryProps) {
  const reduced = useReducedMotion();
  const still = searching || Boolean(reduced);
  const [item, setItem] = useState<HTMLLIElement | null>(null);
  const [broken, setBroken] = useState<string | null>(null);
  const ahead = usePrefetch(job);
  const fail = useFail();
  const name = jobName(job);
  const running = isRunning(job);
  const sending = isSending(job);
  const pictured = job.hasThumbnail && broken !== job.mediaKey;
  const act = (action: Action) => () => onAction(job, action, item?.closest<HTMLElement>("[data-list]") ?? null);
  const title = (
    <span dir="auto" className="line-clamp-3 -mb-0.5 pb-0.5 text-left font-read text-base leading-[1.25] font-[650] [overflow-wrap:anywhere]">
      {name}
    </span>
  );

  return (
    <motion.li
      ref={(node) => {
        setItem(node);
        if (typeof ref === "function") return ref(node);
        if (ref) ref.current = node;
      }}
      layout={still ? false : "position"}
      layoutDependency={place}
      data-item={sending ? undefined : job.id}
      variants={rows}
      custom={{ still, instant: sending }}
      initial={!still && (sending || returned.has(job.id)) ? "arriving" : false}
      animate="here"
      exit="gone"
      transition={spring.settle}
      onAnimationComplete={() => returned.delete(job.id)}
      {...ahead}
      className={`relative aspect-[3/4] overflow-hidden rounded-control bg-fill [content-visibility:auto] ${pictured ? "text-on-picture" : "text-text"}`}
    >
      <Travels name={`cover-${job.id}`} when={names && !sending}>
        <span aria-hidden className="absolute inset-0 grid place-items-center text-muted">
          <Icon name={job.status === "error" ? "warning" : job.slides ? "images" : job.kind === "file" ? "volume" : "play"} size={28} />
          {pictured ? (
            // A local file from the worker; next/image would add nothing.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={api.coverUrl(job.id, job.mediaKey, true)}
              alt=""
              loading="lazy"
              decoding="async"
              onError={() => setBroken(job.mediaKey)}
              className="absolute inset-0 size-full object-cover"
            />
          ) : null}
        </span>
      </Travels>
      <div className={`absolute inset-x-0 bottom-0 px-3 pt-12 pb-3 ${pictured ? "picture-fade" : ""}`}>
        {sending ? (
          <span data-row={job.id}>{title}</span>
        ) : (
          <Link
            href={`/t/${job.id}`}
            data-row={job.id}
            role={selecting ? "checkbox" : undefined}
            aria-checked={selecting ? picked : undefined}
            // The whole tile is the link; the more button sits above it.
            className="block outline-none after:absolute after:inset-0 focus-visible:outline-none"
          >
            {title}
          </Link>
        )}
        <p className={`mt-1 flex min-w-0 gap-2 text-xs tabular-nums ${pictured ? "text-on-picture/80 [&_.text-danger]:text-on-picture" : "text-muted"}`}>
          <Details job={job} gettingModel={gettingModel} />
        </p>
        {running ? <Bar value={job.progress ?? 0} className="absolute inset-x-3 bottom-1" /> : null}
      </div>
      {/* Above the picture, which would hide a ring drawn on the link. */}
      <span aria-hidden className={`tile-ring ${picked ? "tile-picked" : ""}`} />
      {selecting && !sending ? (
        <span aria-hidden className="pointer-events-none absolute top-2.5 right-2.5 z-10 grid size-7 place-items-center rounded-full bg-surface text-text">
          <Tick on={picked} />
        </span>
      ) : null}
      {sending || selecting ? null : (
        <Menu
          trigger={
            <IconButton icon="more" size="sm" label={`More for ${name}`} className={`absolute! top-1.5 right-1.5 z-10 ${pictured ? "picture-button" : ""}`} />
          }
          items={entryMenu(job, act, fail)}
        />
      )}
    </motion.li>
  );
});
