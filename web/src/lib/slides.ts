// The text and markup of a slides job. Slides are not speech, so none of the sentence code applies.
import type { Segment } from "./types";

export const slideCount = (n: number) => `${n} slide${n === 1 ? "" : "s"}`;

/** What one slide says, as paragraphs. Empty for a slide without text. */
export function slideParagraphs(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
}

/** Names a paragraph of a slide or of the on-screen text, where it is drawn and where it is selected. */
export const paragraphKey = (segment: number, paragraph: number) => `${segment}:${paragraph}`;

export function paragraphRuns(segments: readonly Pick<Segment, "id" | "text">[]): { key: string; text: string }[] {
  return segments.flatMap((segment) => slideParagraphs(segment.text).map((text, p) => ({ key: paragraphKey(segment.id, p), text })));
}

/** The text shown in a video, as plain text. With `stamp`, each text leads with when it appears. */
export function screenText(segments: readonly Pick<Segment, "start" | "text">[], stamp?: (seconds: number) => string): string {
  return segments
    .map((segment) => {
      const words = slideParagraphs(segment.text).join("\n\n");
      return words && stamp ? `${stamp(segment.start)}  ${words}` : words;
    })
    .filter(Boolean)
    .join("\n\n");
}

/** Between two slides, so they stay apart wherever the text is pasted. */
const BETWEEN = "\n\n---\n\n";

/** Every slide's words as plain text. Slides without text are left out. */
export function slidesText(segments: readonly Pick<Segment, "text">[]): string {
  return segments
    .map((segment) => slideParagraphs(segment.text).join("\n\n"))
    .filter(Boolean)
    .join(BETWEEN);
}

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => ENTITIES[c]);

/** Wide enough to read, narrow enough to sit in a document. */
const PICTURE_WIDTH = 540;

/** For each slide in order: its picture, then its text. `pictures` are data URLs. */
export function slidesHtml(pictures: readonly string[], segments: readonly Pick<Segment, "text">[]): string {
  return pictures
    .map((picture, i) => {
      const words = slideParagraphs(segments[i]?.text ?? "")
        .map((paragraph) => `<p dir="auto">${escapeHtml(paragraph).replace(/\r?\n/g, "<br>")}</p>`)
        .join("");
      return `<p><img src="${escapeHtml(picture)}" alt="Slide ${i + 1}" width="${PICTURE_WIDTH}"></p>${words}`;
    })
    .join("\n");
}
