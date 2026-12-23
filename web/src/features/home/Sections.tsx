"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import Link from "next/link";
import { Button, spring } from "@/components/ui";
import { jobName } from "@/lib/format";
import { isSending, set } from "@/lib/store";
import type { Job } from "@/lib/types";
import type { Ref } from "react";
import { useJobActions } from "../library/actions";
import { useJobs } from "../library/data";
import { Cover, Entry, isRunning, stageName } from "../library/Entry";
import { Bar } from "../shared/Bar";
import { useWide } from "../shared/media";
import { useStore } from "../shared/useStore";

const heading = "text-lg";

function Running({ ref, job, gettingModel, onCancel }: { ref?: Ref<HTMLLIElement>; job: Job; gettingModel: boolean; onCancel: (job: Job) => void }) {
  const reduced = useReducedMotion();
  const title = (
    <span dir="auto" className="line-clamp-2 text-left font-read leading-snug [overflow-wrap:anywhere]">
      {jobName(job)}
    </span>
  );
  return (
    <motion.li
      ref={ref}
      layout={reduced ? false : "position"}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: isSending(job) ? 0 : 0.15 } }}
      transition={spring.settle}
      className="flex min-h-20 items-center gap-3 border-t border-line py-3 first:border-t-0"
    >
      <Cover job={job} />
      <div className="min-w-0 flex-1">
        {isSending(job) ? (
          title
        ) : (
          <Link href={`/t/${job.id}`} className="flex items-center rounded-chip underline-offset-4 hover:underline pointer-coarse:min-h-11">
            {title}
          </Link>
        )}
        <p className="text-sm text-muted tabular-nums">{stageName(job, gettingModel)}</p>
        <Bar value={job.progress ?? 0} className="mt-1.5" />
      </div>
      <Button icon="stop" className={isSending(job) ? "invisible" : ""} aria-label={`Cancel ${jobName(job)}`} onClick={() => onCancel(job)}>
        Cancel
      </Button>
    </motion.li>
  );
}

export function InProgress() {
  const jobs = useJobs();
  const gettingModel = useStore((s) => s.model.transcribe.state === "downloading");
  const act = useJobActions();
  // Oldest first: the order they will finish in.
  const running = jobs.filter(isRunning).reverse();
  if (!running.length) return null;
  return (
    <section aria-label="In progress">
      <h2 className={heading}>In progress</h2>
      <ul className="relative mt-1 [&>li:last-child]:pb-0">
        <AnimatePresence initial={false} mode="popLayout">
          {running.map((job) => (
            <Running key={job.id} job={job} gettingModel={gettingModel} onCancel={(j) => act(j, "cancel", null)} />
          ))}
        </AnimatePresence>
      </ul>
    </section>
  );
}

/** Where the sidebar is hidden, the latest few are one tap away. */
export function Recent() {
  const jobs = useJobs();
  const gettingModel = useStore((s) => s.model.transcribe.state === "downloading");
  const act = useJobActions();
  const wide = useWide();
  const drawer = useStore((s) => s.drawer);
  const latest = jobs.filter((j) => !isRunning(j)).slice(0, 3);
  if (!latest.length) return null;
  return (
    <section aria-label="Recent" className="lg:hidden" data-library>
      <div className="-my-2.5 flex items-center justify-between gap-3">
        <h2 className={heading}>Recent</h2>
        <Button data-fallback icon="library" aria-haspopup="dialog" onClick={() => set({ drawer: true })}>
          See all
        </Button>
      </div>
      <ul data-list className="relative -mx-2 mt-4 flex flex-col gap-0.5">
        <AnimatePresence initial={false} mode="popLayout">
          {latest.map((job, i) => (
            <Entry key={job.id} job={job} current={false} gettingModel={gettingModel} place={i} names={!wide && !drawer} onAction={act} />
          ))}
        </AnimatePresence>
      </ul>
    </section>
  );
}

const STEPS = [
  "Copy the link of a reel, carousel or post on Instagram.",
  "Press Paste link here, or choose a video from this computer.",
  "Press Transcribe and read the words as they arrive, from the sound or the pictures.",
];

export function Steps() {
  const ready = useStore((s) => s.ready);
  const jobs = useJobs();
  if (!ready || jobs.length) return null;
  return (
    <section aria-label="How it works">
      <h2 className={heading}>How it works</h2>
      <ol className="mt-2 flex flex-col gap-2 text-muted">
        {STEPS.map((step, i) => (
          <li key={step} className="grid grid-cols-[1.5rem_1fr]">
            <span aria-hidden className="tabular-nums">
              {i + 1}
            </span>
            {step}
          </li>
        ))}
      </ol>
    </section>
  );
}
