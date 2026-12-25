import type { Job, Segment } from "./types";

/** "0:48", "12:05", "1:02:03". */
export function clock(seconds: number): string {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

/** A length in words, for the meta line. */
export function spoken(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return count(total, "second");
  const minutes = Math.round(total / 60);
  if (minutes < 60) return count(minutes, "minute");
  const rest = minutes % 60;
  return rest ? `${count(Math.floor(minutes / 60), "hour")} ${count(rest, "minute")}` : count(minutes / 60, "hour");
}

/** The dashboard's one line: how many, how long, how many lately. */
export function totals({ transcripts, seconds, lastWeek }: { transcripts: number; seconds: number; lastWeek: number }): string {
  if (!transcripts) return "No transcripts yet";
  const parts = [count(transcripts, "transcript")];
  const minutes = Math.round(seconds / 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  // Slides have no length, so a library of them says nothing about time.
  if (seconds > 0) {
    const length = !minutes ? "under 1 min" : [h ? `${h} h` : "", m ? `${m} min` : ""].filter(Boolean).join(" ");
    parts.push(`${length} transcribed`);
  }
  parts.push(`${lastWeek || "none"} in the last 7 days`);
  return parts.join(", ");
}

/** 0 to 1 as "40%". Null when unknown. */
export function percent(value: number | null | undefined): string | null {
  return typeof value === "number" ? `${Math.round(Math.min(1, Math.max(0, value)) * 100)}%` : null;
}

export function splitLinks(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).filter(Boolean))];
}

export function languageName(code: string | null): string | null {
  if (!code) return null;
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(code) ?? null;
  } catch {
    return null;
  }
}

export function direction(language: string | null): "rtl" | "auto" {
  return language && ["ar", "fa", "he", "ur", "ps", "yi", "sd"].includes(language) ? "rtl" : "auto";
}

export function jobName(job: Pick<Job, "title" | "url" | "itemIndex" | "itemCount">): string {
  const base = job.title?.trim() || job.url?.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "") || "Untitled";
  return job.itemIndex && (job.itemCount ?? 0) > 1 ? `${base} (${job.itemIndex} of ${job.itemCount})` : base;
}

export interface Sentence {
  /** Stable while later segments arrive: first segment id and piece number. */
  key: string;
  start: number;
  end: number;
  text: string;
}

export interface Paragraph {
  key: string;
  sentences: Sentence[];
}

const PAUSE = 1.2;
const SENTENCES = 4;
const LONG_SENTENCE = 240;
const LONG_PARAGRAPH = 520;
const BREAK = /(?<=[.!?…؟۔]["'”’»)\]]*)\s+|(?<=[。！？])/u;
const ENDED = /[.!?…؟۔。！？]["'”’»)\]]*$/u;
const CJK_END = /[\u3000-\u30ff\u3400-\u9fff\uff00-\uffef]$/u;

const inked = (s: string) => s.replace(/\s+/g, "").length;

/** Time of the nth non-space character of a segment. */
function timeAt(segment: Segment, index: number, total: number, edge: "start" | "end"): number {
  if (segment.words.length) {
    let seen = 0;
    for (const word of segment.words) {
      seen += inked(word.text);
      if (seen > index) return word[edge];
    }
    return segment.words[segment.words.length - 1][edge];
  }
  const at = (index + (edge === "end" ? 1 : 0)) / Math.max(1, total);
  return segment.start + (segment.end - segment.start) * Math.min(1, at);
}

/** Recognised lines are not sentences. Split and join them until they are. */
export function toSentences(segments: readonly Segment[]): Sentence[] {
  const out: Sentence[] = [];
  let open = false;
  for (const segment of segments) {
    const text = segment.text.trim();
    if (!text) continue;
    const total = inked(text);
    let offset = 0;
    text.split(BREAK).filter((p) => p.trim()).forEach((raw, i) => {
      const piece = raw.trim();
      const length = inked(piece);
      const start = timeAt(segment, offset, total, "start");
      const end = timeAt(segment, offset + length - 1, total, "end");
      offset += length;
      const last = out[out.length - 1];
      if (open && last && start - last.end <= PAUSE && last.text.length < LONG_SENTENCE) {
        const joiner = CJK_END.test(last.text) ? "" : " ";
        out[out.length - 1] = { ...last, end, text: last.text + joiner + piece };
      } else {
        out.push({ key: `${segment.id}.${i}`, start, end, text: piece });
      }
      open = !ENDED.test(piece);
    });
  }
  return out;
}

/** A new paragraph after a pause, or after about four sentences. */
export function toParagraphs(sentences: readonly Sentence[]): Paragraph[] {
  const out: Paragraph[] = [];
  let length = 0;
  for (const sentence of sentences) {
    const current = out[out.length - 1];
    const previous = current?.sentences[current.sentences.length - 1];
    if (!current || !previous || sentence.start - previous.end > PAUSE || current.sentences.length >= SENTENCES || length >= LONG_PARAGRAPH) {
      out.push({ key: sentence.key, sentences: [sentence] });
      length = sentence.text.length;
    } else {
      current.sentences.push(sentence);
      length += sentence.text.length;
    }
  }
  return out;
}

export function plainText(paragraphs: readonly Paragraph[], times: boolean): string {
  if (times) {
    return paragraphs.flatMap((p) => p.sentences.map((s) => `${clock(s.start)}  ${s.text}`)).join("\n");
  }
  return paragraphs
    .map((p) => p.sentences.reduce((all, s) => (all ? all + (CJK_END.test(all) ? "" : " ") + s.text : s.text), ""))
    .join("\n\n");
}

/** Index of the last sentence that has started, or -1. */
export function sentenceAt(sentences: readonly Sentence[], time: number): number {
  let low = 0;
  let high = sentences.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (sentences[mid].start <= time + 0.05) {
      found = mid;
      low = mid + 1;
    } else high = mid - 1;
  }
  return found;
}

/** The library's headings: Today, Yesterday, Earlier this week, then months. Local time, weeks start on Monday. */
export function dayGroup(iso: string, now = new Date()): string {
  const then = new Date(iso);
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  // Rounded, so a 23 or 25 hour day at a clock change still counts as one.
  const days = Math.round((midnight(now) - midnight(then)) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days <= (now.getDay() + 6) % 7) return "Earlier this week";
  const month = then.toLocaleString("en", { month: "long" });
  return then.getFullYear() === now.getFullYear() ? month : `${month} ${then.getFullYear()}`;
}

const LINK =
  /(?:https?:\/\/)?(?<![\w.-])(?:(?:www|m)\.)?(?:instagram\.com\/|youtu\.be\/[\w-]{11}|youtube(?:-nocookie)?\.com\/(?:(?:shorts|live|embed)\/[\w-]{11}|watch\?(?:[^\s,<>"'#]*&)?v=[\w-]{11}))[^\s,<>"']*/gi;

/** Every Instagram link and YouTube video link in a piece of text, without the punctuation around it. */
export function postLinks(text: string): string[] {
  const found = text.match(LINK) ?? [];
  return [...new Set(found.map((link) => link.replace(/[.;:!?)\]]+$/, "")))];
}
