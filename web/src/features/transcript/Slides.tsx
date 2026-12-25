"use client";

import { useState, type ReactNode } from "react";
import { api } from "@/lib/api";
import type { Marks } from "@/lib/highlights";
import { paragraphKey, slideParagraphs } from "@/lib/slides";
import type { Job, Segment } from "@/lib/types";
import { Marked } from "./Marked";

/**
 * One slide's picture in a 4:5 frame that is there before it arrives. Any other
 * shape sits inside it, so nothing below ever moves.
 */
function Picture({ src, alt, status }: { src: string; alt: string; status: Job["status"] }) {
  // A picture asked for too early is asked for again once the job moves on.
  const [brokenAt, setBrokenAt] = useState<Job["status"] | null>(null);
  return (
    <div className="relative grid aspect-[4/5] w-full place-items-center self-start overflow-hidden rounded-control bg-fill">
      {brokenAt === status ? (
        <p className="px-4 text-center font-body text-sm text-muted">This picture did not load.</p>
      ) : (
        // A local file from the worker; next/image would add nothing.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt={alt} loading="lazy" decoding="async" onError={() => setBrokenAt(status)} className="absolute inset-0 size-full object-contain" />
      )}
    </div>
  );
}

/** Every slide in order: its picture and the words read from it. */
export function Slides({
  job,
  count,
  segments,
  running,
  cat,
  marks,
}: {
  job: Job;
  count: number;
  segments: readonly Segment[];
  running: boolean;
  /** Waits where the next words will appear. */
  cat: ReactNode;
  /** What the reader highlighted. */
  marks: Marks;
}) {
  const texts = new Map(segments.map((segment) => [segment.id, segment.text]));
  // Only words that arrive in front of the reader fade in.
  const [there] = useState(() => new Set(texts.keys()));
  const next = running ? Array.from({ length: count }, (_, i) => i).find((i) => !texts.has(i)) : undefined;

  return (
    <ol aria-label="Slides" data-hl="original" className="[--slide-scale:1] sm:[--slide-scale:0.9]">
      {Array.from({ length: count }, (_, i) => {
        const text = texts.get(i);
        return (
          // data-s and data-t are how the reader's place is kept across a reload.
          <li
            key={i}
            data-s={i}
            data-t={i}
            className="grid scroll-mt-32 gap-4 border-t border-line py-6 first:border-t-0 first:pt-0 sm:grid-cols-[15rem_minmax(0,1fr)] sm:gap-6"
          >
            <Picture src={api.slideUrl(job.id, i + 1, job.mediaKey)} alt={`Slide ${i + 1} of ${count}`} status={job.status} />
            {/* Room for a few lines is held on a phone; beside the picture there is room already. */}
            <div className="min-h-36 min-w-0 sm:min-h-0">
              <h2 className="text-sm font-normal tracking-normal text-muted tabular-nums">Slide {i + 1}</h2>
              {text === undefined ? (
                i === next ? (
                  <div className="mt-3">{cat}</div>
                ) : null
              ) : (
                <div
                  className={`mt-2 font-read leading-[1.55] text-pretty [overflow-wrap:anywhere] ${running && !there.has(i) ? "ink" : ""}`}
                  style={{ fontSize: "calc(var(--read-size, 21px) * var(--read-scale, 1) * var(--slide-scale))" }}
                >
                  {text.trim() ? (
                    slideParagraphs(text).map((paragraph, p) => (
                      <p key={p} data-run={paragraphKey(i, p)} dir="auto" className="mb-[0.8em] whitespace-pre-line last:mb-0">
                        <Marked text={paragraph} pieces={marks.pieces.get(paragraphKey(i, p))} />
                      </p>
                    ))
                  ) : (
                    <p className="font-body text-sm text-muted">No text on this slide.</p>
                  )}
                </div>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
