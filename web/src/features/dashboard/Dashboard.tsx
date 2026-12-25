"use client";

import { AnimatePresence } from "motion/react";
import Link from "next/link";
import type { ReactNode } from "react";
import { Icon, type IconName } from "@/components/icons";
import { Mascot } from "@/components/mascot";
import { countIn, folderPath, foldersIn } from "@/lib/folders";
import { totals } from "@/lib/format";
import type { Job } from "@/lib/types";
import { LinkField } from "../home/LinkField";
import { InProgress, Steps } from "../home/Sections";
import { useJobActions } from "../library/actions";
import { useJobs, usePinned } from "../library/data";
import { Entry, isRunning } from "../library/Entry";
import { useStats } from "../library/stats";
import { HISTORY, UNSORTED } from "../shared/nav";
import { useStore } from "../shared/useStore";

/** A plain row that leads to a page, with how many are there. */
function Row({ href, icon, name, count }: { href: string; icon: IconName; name: string; count: number | null }) {
  return (
    <li>
      <Link href={href} className="flex h-11 items-center gap-3 rounded-control px-2 font-medium hover:bg-fill">
        <Icon name={icon} />
        <span dir="auto" className="min-w-0 flex-1 truncate text-left">
          {name}
        </span>
        <span className="shrink-0 text-sm font-normal text-muted tabular-nums">{count}</span>
      </Link>
    </li>
  );
}

function Entries({ title, jobs, travels, action }: { title: string; jobs: Job[]; travels: (job: Job) => boolean; action?: ReactNode }) {
  const gettingModel = useStore((s) => s.model.transcribe.state === "downloading");
  const act = useJobActions();
  if (!jobs.length) return null;
  return (
    <section aria-label={title}>
      <div className="-my-2.5 flex min-h-10 items-center justify-between gap-3">
        <h2 className="text-lg">{title}</h2>
        {action}
      </div>
      <ul data-list className="relative -mx-2 mt-4 flex flex-col gap-0.5">
        <AnimatePresence initial={false} mode="popLayout">
          {jobs.map((job, i) => (
            <Entry key={job.id} job={job} current={false} gettingModel={gettingModel} place={i} names={travels(job)} onAction={act} />
          ))}
        </AnimatePresence>
      </ul>
    </section>
  );
}

const seeAll = (
  <Link
    href={HISTORY}
    className="inline-flex h-10 items-center gap-2 rounded-control bg-fill pr-4 pl-3 font-medium text-text transition-transform duration-100 hover:bg-[color-mix(in_oklab,var(--text)_6%,var(--fill))] active:scale-[0.97] pointer-coarse:h-11"
  >
    <Icon name="history" />
    See all
  </Link>
);

export function Dashboard() {
  const ready = useStore((s) => s.ready);
  const folders = useStore((s) => s.folders);
  const jobs = useJobs();
  const stats = useStats();
  const pinned = usePinned();
  const empty = ready && !jobs.length;
  // These arrive together, so none of them pushes another down as it lands.
  const settled = ready && stats !== undefined && (pinned.known || Boolean(pinned.failed));
  const top = foldersIn(folders, null);
  const kept = new Set(pinned.jobs.map((job) => job.id));
  const latest = jobs.filter((j) => !isRunning(j)).slice(0, 5);

  return (
    <main data-library className="mx-auto w-full max-w-[40rem] px-5 pt-8 pb-24 lg:pt-16">
      <title>insa-url</title>
      <h1 data-fallback tabIndex={-1} className="text-2xl outline-none focus-visible:outline-none">
        Dashboard
      </h1>
      <div className="mt-5">
        <LinkField />
      </div>
      <div className="mt-6 *:mt-10 [&>*:first-child]:mt-0">
        <InProgress />
        {settled ? (
          <>
            {stats?.unsorted && folders.length ? (
              <ul aria-label="Not in a folder" className="-mx-2">
                <Row href={UNSORTED} icon="unsorted" name="Unsorted" count={stats.unsorted} />
              </ul>
            ) : null}
            {top.length ? (
              <section aria-label="Folders">
                <h2 className="text-lg">Folders</h2>
                <ul className="-mx-2 mt-2 flex flex-col gap-0.5">
                  {top.map((folder) => (
                    <Row key={folder.id} href={folderPath(folder.id)} icon="folder" name={folder.name} count={stats ? countIn(folders, stats.folders, folder.id) : null} />
                  ))}
                </ul>
              </section>
            ) : null}
            <Entries title="Pinned" jobs={pinned.jobs} travels={() => true} />
            {/* A cover can only travel from one place, so a pinned one travels from above. */}
            <Entries title="Recent" jobs={latest} travels={(job) => !kept.has(job.id)} action={seeAll} />
          </>
        ) : null}
        {empty ? <Mascot state="idle" size={96} tail="up" /> : null}
        <Steps />
      </div>
      {/* Its height is kept, so the numbers arriving move nothing. */}
      <p className="mt-10 min-h-6 text-sm text-balance text-muted tabular-nums">{stats && !empty ? totals(stats) : null}</p>
    </main>
  );
}
