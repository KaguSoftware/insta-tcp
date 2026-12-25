"use client";

import { memo, type MouseEvent } from "react";
import { Button } from "@/components/ui";
import { markSignature, type Marks } from "@/lib/highlights";
import { clock, percent } from "@/lib/format";
import { paragraphKey, slideParagraphs } from "@/lib/slides";
import type { Job, Segment } from "@/lib/types";
import { Marked } from "./Marked";

const Row = memo(
  function Row({ segment, marks, far }: { segment: Segment; marks: Marks; sig: string; far: boolean }) {
    return (
      <>
        {slideParagraphs(segment.text).map((text, p) => {
          const key = paragraphKey(segment.id, p);
          return (
            <p key={key} data-run={key} dir="auto" className="mb-[0.5em] whitespace-pre-line last:mb-0" style={far ? { contentVisibility: "auto", containIntrinsicSize: "auto 3em" } : undefined}>
              <Marked text={text} pieces={marks.pieces.get(key)} />
            </p>
          );
        })}
      </>
    );
  },
  (a, b) => a.segment.text === b.segment.text && a.sig === b.sig && a.far === b.far,
);

/** The text shown in the video, with when it appeared; or how far reading it has got. */
export function Screen({
  job,
  segments,
  marks,
  playable,
  alone,
  onPlay,
  onRead,
  onCancel,
}: {
  job: Job;
  /** Null until there is anything to show. */
  segments: readonly Segment[] | null;
  marks: Marks;
  playable: boolean;
  /** There was no speech: this is the whole transcript. */
  alone: boolean;
  onPlay: (start: number) => void;
  onRead: () => void;
  onCancel: () => void;
}) {
  const reading = job.screen === "queued" || job.screen === "running";
  if (job.screen === "none") return null;
  const list = segments?.filter((s) => s.text.trim()) ?? [];
  const far = list.length > 80;
  const long = (job.duration ?? 0) >= 3600;

  const click = (start: number) => (e: MouseEvent) => {
    // Selecting text, or pressing a highlight, must not start the audio.
    if (playable && getSelection()?.isCollapsed !== false && !(e.target as Element).closest("button, [data-h]")) onPlay(start);
  };

  return (
    <section aria-label="On screen" className={alone ? "" : "mt-12 border-t border-line pt-8"}>
      <h2 className="text-sm font-[650] tracking-normal text-muted">On screen</h2>
      {reading ? (
        <div className="mt-2">
          <div className="flex min-h-11 items-center gap-3">
            <p className="min-w-0 flex-1 text-sm text-muted tabular-nums">
              <span role="status">Reading the text on screen</span> <span aria-hidden>{percent(job.screenProgress) ?? ""}</span>
            </p>
            <Button size="sm" icon="close" onClick={onCancel}>
              Cancel
            </Button>
          </div>
          <div aria-hidden className="h-px bg-line">
            <div
              className="h-px origin-left bg-muted transition-transform duration-300 motion-reduce:transition-none"
              style={{ transform: `scaleX(${job.screenProgress ?? 0})` }}
            />
          </div>
        </div>
      ) : null}
      {job.screen === "error" ? (
        <div className="mt-2 flex flex-col items-start gap-3">
          <p role="alert" className="text-sm text-muted">
            <span className="text-danger">{job.screenError?.message ?? "The text on screen could not be read."}</span> {job.screenError?.hint}
          </p>
          <Button icon="retry" onClick={onRead}>
            Try again
          </Button>
        </div>
      ) : null}
      {job.screen === "done" && segments && !list.length ? <p className="mt-2 text-sm text-muted">No text is shown in this video.</p> : null}
      {list.length ? (
        <ol data-hl="screen" className="mt-4 font-read leading-[1.55] text-pretty [overflow-wrap:anywhere]" style={{ fontSize: "calc(var(--read-size, 21px) * var(--read-scale, 1) * 0.92)" }}>
          {list.map((segment) => (
            <li key={segment.id} className={`mb-[1em] grid items-baseline gap-3 ${long ? "grid-cols-[4.6rem_minmax(0,1fr)]" : "grid-cols-[3.4rem_minmax(0,1fr)]"}`}>
              {playable ? (
                <button
                  type="button"
                  aria-label={`Play from ${clock(segment.start)}`}
                  onClick={() => onPlay(segment.start)}
                  className="relative justify-self-start rounded-chip bg-fill px-1.5 py-0.5 font-body text-sm text-text tabular-nums select-none after:absolute after:-inset-2.5 active:scale-95"
                >
                  {clock(segment.start)}
                </button>
              ) : (
                <span className="font-body text-sm text-muted tabular-nums select-none">{clock(segment.start)}</span>
              )}
              <div onClick={click(segment.start)} className={playable ? "cursor-pointer" : undefined}>
                <Row segment={segment} marks={marks} far={far} sig={markSignature(marks, slideParagraphs(segment.text).map((_, p) => paragraphKey(segment.id, p)))} />
              </div>
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}
