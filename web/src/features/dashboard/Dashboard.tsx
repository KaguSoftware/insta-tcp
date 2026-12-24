"use client";

import { AnimatePresence } from "motion/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Icon } from "@/components/icons";
import { Mascot } from "@/components/mascot";
import { Button } from "@/components/ui";
import { api } from "@/lib/api";
import { totals } from "@/lib/format";
import type { Stats } from "@/lib/types";
import { InProgress, Steps } from "../home/Sections";
import { useJobActions } from "../library/actions";
import { useJobs } from "../library/data";
import { Entry, isRunning } from "../library/Entry";
import { pasteLink } from "../shared/intake";
import { useSecure } from "../shared/media";
import { goNew, HISTORY, HOME } from "../shared/nav";
import { useStore } from "../shared/useStore";

// Kept past the page, so coming back does not blank the line.
let lastStats: Stats | null = null;

/** The server's totals, asked for again whenever the set of finished jobs changes. */
function useStats(ready: boolean, done: string) {
  const [stats, setStats] = useState(() => lastStats);
  // Asked again after a lost connection, in case the first try fell into it.
  const lost = useStore((s) => s.lost);
  useEffect(() => {
    if (!ready) return;
    const abort = new AbortController();
    // Lets a delete reach the server first, and gathers jobs that change together.
    const timer = setTimeout(() => {
      api.stats(abort.signal).then(
        (next) => setStats((lastStats = next)),
        () => {
          if (!abort.signal.aborted) setStats((lastStats = null));
        },
      );
    }, 200);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [ready, done, lost]);
  return stats;
}

function Recent() {
  const jobs = useJobs();
  const gettingModel = useStore((s) => s.model.transcribe.state === "downloading");
  const act = useJobActions();
  const latest = jobs.filter((j) => !isRunning(j)).slice(0, 5);
  if (!latest.length) return null;
  return (
    <section aria-label="Recent">
      <div className="-my-2.5 flex items-center justify-between gap-3">
        <h2 className="text-lg">Recent</h2>
        <Link
          href={HISTORY}
          className="inline-flex h-10 items-center gap-2 rounded-control bg-fill pr-4 pl-3 font-medium text-text transition-transform duration-100 hover:bg-[color-mix(in_oklab,var(--text)_6%,var(--fill))] active:scale-[0.97] pointer-coarse:h-11"
        >
          <Icon name="history" />
          See all
        </Link>
      </div>
      <ul data-list className="relative -mx-2 mt-4 flex flex-col gap-0.5">
        <AnimatePresence initial={false} mode="popLayout">
          {latest.map((job, i) => (
            <Entry key={job.id} job={job} current={false} gettingModel={gettingModel} place={i} names onAction={act} />
          ))}
        </AnimatePresence>
      </ul>
    </section>
  );
}

export function Dashboard() {
  const router = useRouter();
  const secure = useSecure();
  const ready = useStore((s) => s.ready);
  const jobs = useJobs();
  const done = jobs
    .filter((j) => j.status === "done")
    .map((j) => j.id)
    .join();
  const stats = useStats(ready, done);
  const empty = ready && !jobs.length;

  return (
    <main data-library className="mx-auto w-full max-w-[40rem] px-5 pt-8 pb-24 lg:pt-16">
      <title>insa-url</title>
      <h1 className="text-2xl">Dashboard</h1>
      <div className="mt-5 flex flex-wrap gap-2">
        <Button data-fallback variant="primary" icon="plus" onClick={() => goNew(HOME, router.push)}>
          New transcript
        </Button>
        {secure ? (
          <Button
            icon="paste"
            onClick={async () => {
              goNew(HOME, router.push);
              await pasteLink();
            }}
          >
            Paste link
          </Button>
        ) : null}
      </div>
      <div className="mt-10 *:mt-10 [&>*:first-child]:mt-0">
        <InProgress />
        <Recent />
        {empty ? <Mascot state="idle" size={96} tail="up" /> : null}
        <Steps />
      </div>
      {/* Its height is kept, so the numbers arriving move nothing. */}
      <p className="mt-10 min-h-6 text-sm text-balance text-muted tabular-nums">{stats && !empty ? totals(stats) : null}</p>
    </main>
  );
}
