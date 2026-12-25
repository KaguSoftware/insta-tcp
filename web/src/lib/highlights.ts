// Where a highlight is. The server knows it as places in segments; the page shows sentences and
// paragraphs cut from those segments. Splitting and joining only ever add or drop white space, so
// the nth visible character on screen is the nth visible character of the segments.
import type { Highlight, Segment } from "./types";

type Line = Pick<Segment, "id" | "text">;

/** A stretch of text as it stands on screen: a sentence, or a paragraph of a slide. */
export interface Run {
  key: string;
  text: string;
}

/** A place on screen: a run, and an offset into its text as the DOM counts (UTF-16). */
export interface Point {
  run: string;
  offset: number;
}

/** A place in the segments. `start` and `end` count characters (code points), as the server does. */
export type Anchor = Pick<Highlight, "segment" | "start" | "endSegment" | "end">;

/** A part of a run under one or more highlights. */
export interface Piece {
  from: number;
  to: number;
  ids: string[];
}

export interface Marks {
  /** By run key. Only runs with something highlighted are here. */
  pieces: ReadonlyMap<string, readonly Piece[]>;
  /** Runs whose following space is highlighted too, with the highlights that cross it. */
  bridges: ReadonlyMap<string, readonly string[]>;
}

export const NO_MARKS: Marks = { pieces: new Map(), bridges: new Map() };

export const tidy = (text: string) => text.split(/\s+/).filter(Boolean).join(" ");

/** Visible characters, each with where it starts and ends in the text. */
function ink(text: string, take: (char: string, from: number, to: number) => void) {
  let at = 0;
  for (const char of text) {
    if (!/\s/.test(char)) take(char, at, at + char.length);
    at += char.length;
  }
}

/** A DOM offset as a count of characters, and back. */
const toChars = (text: string, offset: number) => [...text.slice(0, offset)].length;
const fromChars = (text: string, chars: number) => [...text].slice(0, Math.max(0, chars)).join("").length;

/** One visible character: which segment or run holds it, and where. */
interface Spot {
  in: number;
  from: number;
  to: number;
}

export interface Layout {
  segments: readonly Line[];
  runs: readonly Run[];
  /** The same characters, in order, seen from both sides. */
  stored: readonly Spot[];
  shown: readonly Spot[];
  /** Run key to the range of characters it holds. */
  held: ReadonlyMap<string, { first: number; after: number; index: number }>;
}

export function layoutOf(segments: readonly Line[], runs: readonly Run[]): Layout {
  const stored: Spot[] = [];
  const chars: string[] = [];
  segments.forEach((segment, i) =>
    ink(segment.text, (char, from, to) => {
      chars.push(char);
      stored.push({ in: i, from, to });
    }),
  );
  const shown: Spot[] = [];
  const held = new Map<string, { first: number; after: number; index: number }>();
  let same = true;
  runs.forEach((run, index) => {
    const first = shown.length;
    ink(run.text, (char, from, to) => {
      // Should the two ever disagree, nothing after that point is offered.
      same &&= chars[shown.length] === char;
      if (same) shown.push({ in: index, from, to });
    });
    held.set(run.key, { first, after: shown.length, index });
  });
  return { segments, runs, stored, shown, held };
}

/** How many characters come before this place; `spots` are in order. */
function before(spots: readonly Spot[], unit: number, offset: number): number {
  let low = 0;
  let high = spots.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    const spot = spots[mid];
    if (spot.in < unit || (spot.in === unit && spot.from < offset)) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** What is selected between two places on screen, as the server wants it. Null when it is only space. */
export function anchorOf(layout: Layout, from: Point, to: Point): (Anchor & { text: string }) | null {
  const a = layout.held.get(from.run);
  const b = layout.held.get(to.run);
  if (!a || !b) return null;
  const first = before(layout.shown, a.index, from.offset);
  const after = Math.min(before(layout.shown, b.index, to.offset), layout.stored.length);
  if (first >= after) return null;
  const head = layout.stored[first];
  const tail = layout.stored[after - 1];
  const anchor = {
    segment: layout.segments[head.in].id,
    start: toChars(layout.segments[head.in].text, head.from),
    endSegment: layout.segments[tail.in].id,
    end: toChars(layout.segments[tail.in].text, tail.to),
  };
  return { ...anchor, text: quote(layout.segments, anchor) };
}

/** The words the segments hold at an anchor, white space tidied. Empty when the place is gone. */
export function quote(segments: readonly Line[], anchor: Anchor): string {
  const first = segments.findIndex((s) => s.id === anchor.segment);
  const last = segments.findIndex((s) => s.id === anchor.endSegment);
  if (first < 0 || last < first) return "";
  const parts = segments.slice(first, last + 1).map((segment, i, all) => {
    const from = i === 0 ? fromChars(segment.text, anchor.start) : 0;
    const to = i === all.length - 1 ? fromChars(segment.text, anchor.end) : segment.text.length;
    return segment.text.slice(from, to);
  });
  return tidy(parts.join(" "));
}

/** Scripts written with spaces, where a match must not begin or end inside a word. */
const SPACED = /[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Arabic}\p{Script=Hebrew}\p{Number}]/u;
const inside = (a: string | undefined, b: string | undefined) => Boolean(a && b && SPACED.test(a) && SPACED.test(b));

/**
 * Where a highlight's words are now: at its anchor, else the nearest place that has
 * the same words, else nowhere.
 */
export function locate(segments: readonly Line[], highlight: Anchor & { text: string }): Anchor | null {
  const words = tidy(highlight.text);
  if (!words) return null;
  const { segment, start, endSegment, end } = highlight;
  if (quote(segments, highlight) === words) return { segment, start, endSegment, end };

  // Everything as one tidied line, remembering where each unit of it came from.
  let line = "";
  const origin: (Spot | null)[] = [];
  segments.forEach((s, i) => {
    let last = -1;
    ink(s.text, (char, from, to) => {
      if (line && from !== last) {
        line += " ";
        origin.push(null);
      }
      line += char;
      for (let u = 0; u < char.length; u++) origin.push({ in: i, from, to });
      last = to;
    });
  });

  const hint = segments.findIndex((s) => s.id >= segment);
  const near = hint < 0 ? segments.length : hint;
  let best: Anchor | null = null;
  let score = Infinity;
  for (let at = line.indexOf(words); at >= 0; at = line.indexOf(words, at + 1)) {
    if (inside(line[at - 1], words[0]) || inside(words.at(-1), line[at + words.length])) continue;
    const head = origin[at]!;
    const tail = origin[at + words.length - 1]!;
    const found = {
      segment: segments[head.in].id,
      start: toChars(segments[head.in].text, head.from),
      endSegment: segments[tail.in].id,
      end: toChars(segments[tail.in].text, tail.to),
    };
    // Segments count for more than characters within one.
    const away = Math.abs(head.in - near) * 1e6 + Math.abs(found.start - start);
    if (away < score) [best, score] = [found, away];
  }
  return best;
}

/** The characters an anchor covers, counted from the start of the text. */
function covered(layout: Layout, ids: ReadonlyMap<number, number>, anchor: Anchor): [number, number] | null {
  const first = ids.get(anchor.segment);
  const last = ids.get(anchor.endSegment);
  if (first === undefined || last === undefined) return null;
  const from = before(layout.stored, first, fromChars(layout.segments[first].text, anchor.start));
  const to = Math.min(before(layout.stored, last, fromChars(layout.segments[last].text, anchor.end)), layout.shown.length);
  return from < to ? [from, to] : null;
}

/** What to draw on screen for these highlights. Those whose words are gone draw nothing. */
export function marksOf(layout: Layout, highlights: readonly (Anchor & { id: string; text: string })[]): Marks {
  if (!highlights.length) return NO_MARKS;
  const ids = new Map(layout.segments.map((s, i) => [s.id, i]));
  const spans = new Map<number, { id: string; from: number; to: number }[]>();
  const bridges = new Map<string, string[]>();
  for (const highlight of highlights) {
    const found = locate(layout.segments, highlight);
    const range = found && covered(layout, ids, found);
    if (!range) continue;
    const [from, to] = range;
    for (let at = layout.shown[from].in; at <= layout.shown[to - 1].in; at++) {
      const run = layout.held.get(layout.runs[at].key)!;
      const head = Math.max(from, run.first);
      const tail = Math.min(to, run.after);
      if (head >= tail) continue;
      spans.set(at, [...(spans.get(at) ?? []), { id: highlight.id, from: layout.shown[head].from, to: layout.shown[tail - 1].to }]);
      if (to > run.after) bridges.set(layout.runs[at].key, [...(bridges.get(layout.runs[at].key) ?? []), highlight.id]);
    }
  }
  const pieces = new Map<string, Piece[]>();
  for (const [at, list] of spans) {
    // Cut at every edge, so overlapping highlights share the parts they have in common.
    const edges = [...new Set(list.flatMap((s) => [s.from, s.to]))].sort((a, b) => a - b);
    const cut: Piece[] = [];
    for (let i = 0; i + 1 < edges.length; i++) {
      const [from, to] = [edges[i], edges[i + 1]];
      const on = list.filter((s) => s.from <= from && s.to >= to).map((s) => s.id);
      if (on.length) cut.push({ from, to, ids: on });
    }
    pieces.set(layout.runs[at].key, cut);
  }
  return { pieces, bridges };
}

/** Changes whenever what is drawn in these runs does. */
export function markSignature(marks: Marks, keys: readonly string[]): string {
  if (!marks.pieces.size) return "";
  return keys
    .map((key) => `${marks.pieces.get(key)?.map((p) => `${p.from}-${p.to}-${p.ids.join(" ")}`).join(",") ?? ""}/${marks.bridges.get(key)?.join(" ") ?? ""}`)
    .join(";");
}
