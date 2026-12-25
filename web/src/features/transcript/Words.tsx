"use client";

import { Fragment, memo, useLayoutEffect, useState, type KeyboardEvent, type MouseEvent } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { spring } from "@/components/ui";
import { clock, type Paragraph, type Sentence } from "@/lib/format";
import { markSignature, type Marks } from "@/lib/highlights";
import type { TranscriptLang } from "@/lib/types";
import { Marked } from "./Marked";

interface Shared {
  active: string | null;
  tab: string | null;
  playable: boolean;
  /** The words that just arrived: this sentence, from this character on. */
  fresh: Fresh | null;
  /** What the reader highlighted. */
  marks: Marks;
}

interface Fresh {
  key: string;
  from: number;
}

function Line({ sentence, active, tab, playable, fresh, marks }: { sentence: Sentence } & Shared) {
  return (
    <span
      data-s={sentence.key}
      data-t={sentence.start}
      data-run={sentence.key}
      role={playable ? "button" : undefined}
      tabIndex={playable ? (tab === sentence.key ? 0 : -1) : undefined}
      aria-current={active === sentence.key || undefined}
      className={`-mx-[0.12em] scroll-mt-32 scroll-mb-40 rounded-[0.25em] box-decoration-clone px-[0.12em] py-[0.08em] ${
        playable ? (active === sentence.key ? "cursor-pointer" : "cursor-pointer hover:bg-fill active:bg-mark") : ""
      }`}
    >
      {fresh?.key === sentence.key ? (
        <>
          {sentence.text.slice(0, fresh.from)}
          <span key={sentence.text.length} className="ink">
            {sentence.text.slice(fresh.from)}
          </span>
        </>
      ) : (
        <Marked text={sentence.text} pieces={marks.pieces.get(sentence.key)} />
      )}
    </span>
  );
}

const owns = (p: Paragraph, key: string | null) => (key && p.sentences.some((s) => s.key === key) ? key : null);

/** Notes what is new at the end of the text while it is still being heard. */
function useFresh(paragraphs: Paragraph[], running: boolean): Fresh | null {
  const last = paragraphs.at(-1)?.sentences.at(-1);
  const [seen, setSeen] = useState(() => ({ key: last?.key, length: last?.text.length ?? 0, fresh: null as Fresh | null }));
  if (last && (last.key !== seen.key || last.text.length !== seen.length)) {
    // What was there when the page opened does not fade in.
    const arrived = running && seen.key !== undefined;
    const from = last.key === seen.key ? seen.length : 0;
    setSeen({ key: last.key, length: last.text.length, fresh: arrived ? { key: last.key, from } : null });
  }
  return running ? seen.fresh : null;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The mark behind the spoken sentence, one box for each line it covers. It glides to the next one. */
function Mark({ root, active, view }: { root: HTMLElement | null; active: string | null; view: string }) {
  const reduced = useReducedMotion();
  const [{ boxes, far }, setMark] = useState<{ boxes: Box[]; far: boolean }>({ boxes: [], far: false });

  useLayoutEffect(() => {
    if (!root) return;
    // The observer also reports once at the start, before the next paint.
    const sizes = new ResizeObserver(() => {
      const line = active ? root.querySelector(`[data-s="${CSS.escape(active)}"]`) : null;
      const origin = root.getBoundingClientRect();
      const boxes = [...(line?.getClientRects() ?? [])].map((r) => ({
        x: r.left - origin.left,
        y: r.top - origin.top,
        width: r.width,
        height: r.height,
      }));
      setMark((old) => ({ boxes, far: Math.abs((boxes[0]?.y ?? 0) - (old.boxes[0]?.y ?? 0)) > 320 }));
    });
    sizes.observe(root);
    return () => sizes.disconnect();
  }, [root, active, view]);

  return (
    <AnimatePresence>
      {boxes.map((box, line) => (
        <motion.span
          key={line}
          aria-hidden
          data-mark
          className="pointer-events-none absolute top-0 left-0 -z-10 rounded-[0.25em] bg-mark"
          initial={{ ...box, opacity: 0 }}
          animate={{ ...box, opacity: 1 }}
          exit={{ opacity: 0 }}
          // Gliding across a screenful reads as a streak, so a jump simply appears.
          transition={reduced || far ? { duration: 0 } : spring.quick}
        />
      ))}
    </AnimatePresence>
  );
}

const Block = memo(
  function Block({ paragraph, far, ...shared }: { paragraph: Paragraph; far: boolean; sig: string } & Shared) {
    const size = far ? Math.ceil(paragraph.sentences.reduce((n, s) => n + s.text.length, 0) / 60) * 1.62 : 0;
    return (
      <p dir="inherit" className="mb-[1em]" style={far ? { contentVisibility: "auto", containIntrinsicSize: `auto ${size}em` } : undefined}>
        {paragraph.sentences.map((sentence) => (
          <Fragment key={sentence.key}>
            <Line sentence={sentence} {...shared} />
            {shared.marks.bridges.has(sentence.key) ? (
              <mark data-h={shared.marks.bridges.get(sentence.key)!.join(" ")} className="hl">
                {" "}
              </mark>
            ) : (
              " "
            )}
          </Fragment>
        ))}
      </p>
    );
  },
  (a, b) => {
    const last = a.paragraph.sentences.length - 1;
    return (
      a.far === b.far &&
      a.sig === b.sig &&
      a.playable === b.playable &&
      a.paragraph.sentences.length === b.paragraph.sentences.length &&
      a.paragraph.sentences[last].text === b.paragraph.sentences[last].text &&
      a.paragraph.sentences[0].text === b.paragraph.sentences[0].text &&
      owns(a.paragraph, a.active) === owns(b.paragraph, b.active) &&
      owns(a.paragraph, a.tab) === owns(b.paragraph, b.tab) &&
      owns(a.paragraph, a.fresh?.key ?? null) === owns(b.paragraph, b.fresh?.key ?? null)
    );
  },
);

export function Words({
  paragraphs,
  times,
  active,
  playable,
  lang,
  dir,
  onPlay,
  running,
  kind,
  marks,
  long,
}: {
  paragraphs: Paragraph[];
  times: boolean;
  active: string | null;
  playable: boolean;
  lang: string | undefined;
  dir: "rtl" | "auto";
  onPlay: (start: number) => void;
  running: boolean;
  /** Which of the two texts this is, for highlights. */
  kind: TranscriptLang;
  marks: Marks;
  /** Times past an hour need a wider column. */
  long: boolean;
}) {
  // One tab stop for the whole text; arrows walk the sentences.
  const [focused, setFocused] = useState<string | null>(null);
  const first = paragraphs[0]?.sentences[0]?.key ?? null;
  const tab = focused ?? active ?? first;
  const fresh = useFresh(paragraphs, running);
  const shared = { active, tab, playable, fresh, marks };
  const [root, setRoot] = useState<HTMLDivElement | null>(null);

  const start = (target: EventTarget) => {
    const line = (target as Element).closest<HTMLElement>("[data-s]");
    return line ? { line, at: Number(line.dataset.t) } : null;
  };

  const onClick = (e: MouseEvent) => {
    const hit = playable ? start(e.target) : null;
    // Selecting text to copy it must not start the audio.
    if (hit && getSelection()?.isCollapsed !== false) onPlay(hit.at);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const hit = playable ? start(e.target) : null;
    if (!hit) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onPlay(hit.at);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const lines = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-s]")];
      lines[lines.indexOf(hit.line) + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
    }
  };

  const far = paragraphs.length > 40;

  return (
    <div
      ref={setRoot}
      lang={lang}
      dir={dir}
      data-hl={kind}
      onClick={onClick}
      onKeyDown={onKeyDown}
      onFocus={(e) => setFocused((e.target as HTMLElement).dataset.s ?? null)}
      className="relative isolate font-read leading-[1.62] text-pretty [overflow-wrap:anywhere]"
      style={{ fontSize: "calc(var(--read-size, 21px) * var(--read-scale, 1))" }}
    >
      <Mark root={root} active={active} view={`${times}:${lang}`} />
      {times ? (
        <ol>
          {paragraphs.flatMap((p) =>
            p.sentences.map((sentence) => (
              <li
                key={sentence.key}
                dir={dir}
                className={`mb-[0.6em] grid items-baseline gap-3 ${long ? "grid-cols-[4.6rem_minmax(0,1fr)]" : "grid-cols-[3.4rem_minmax(0,1fr)]"}`}
                style={far ? { contentVisibility: "auto", containIntrinsicSize: "auto 3.2em" } : undefined}
              >
                <span dir="ltr" className="font-body text-sm text-muted tabular-nums select-none">
                  {clock(sentence.start)}
                </span>
                <span>
                  <Line sentence={sentence} {...shared} />
                </span>
              </li>
            )),
          )}
        </ol>
      ) : (
        paragraphs.map((paragraph) => (
          <Block key={paragraph.key} paragraph={paragraph} far={far} sig={markSignature(marks, paragraph.sentences.map((s) => s.key))} {...shared} />
        ))
      )}
    </div>
  );
}
