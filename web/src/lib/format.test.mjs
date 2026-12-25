// node --test src/lib/format.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { clock, dayGroup, jobName, plainText, postLinks, sentenceAt, splitLinks, spoken, toParagraphs, toSentences, totals } from "./format.ts";

const seg = (id, start, end, text, words = []) => ({ id, start, end, text, words });

test("clock and spoken lengths", () => {
  assert.equal(clock(48.9), "0:48");
  assert.equal(clock(3723), "1:02:03");
  assert.equal(clock(NaN), "0:00");
  assert.equal(spoken(1), "1 second");
  assert.equal(spoken(48), "48 seconds");
  assert.equal(spoken(150), "3 minutes");
  assert.equal(spoken(3600), "1 hour");
  assert.equal(spoken(3720), "1 hour 2 minutes");
});

test("links split on spaces, lines and commas, without repeats", () => {
  assert.deepEqual(splitLinks(" a\nb,  a \n"), ["a", "b"]);
  assert.deepEqual(splitLinks("   "), []);
});

test("sentences split inside a line and join across lines", () => {
  const out = toSentences([seg(0, 0, 2, "It is not yeast. It is"), seg(1, 2, 3, "patience, about 3.5 hours.")]);
  assert.deepEqual(out.map((s) => s.text), ["It is not yeast.", "It is patience, about 3.5 hours."]);
  assert.deepEqual(out.map((s) => s.key), ["0.0", "0.1"]);
});

test("word times give each sentence its start", () => {
  const words = [
    { start: 1, end: 2, text: " One." },
    { start: 5, end: 6, text: " Two." },
  ];
  const out = toSentences([seg(0, 1, 6, "One. Two.", words)]);
  assert.deepEqual(out.map((s) => [s.start, s.end]), [[1, 2], [5, 6]]);
});

test("paragraphs break on a pause and after four sentences", () => {
  const lines = [0, 1, 2, 3, 4].map((i) => seg(i, i, i + 0.9, `Line ${i}.`));
  lines.push(seg(5, 9, 10, "Later."));
  const out = toParagraphs(toSentences(lines));
  assert.deepEqual(out.map((p) => p.sentences.length), [4, 1, 1]);
});

test("appending lines never regroups earlier paragraphs", () => {
  const lines = Array.from({ length: 30 }, (_, i) => seg(i, i * 2, i * 2 + 1.5, i % 3 ? `part ${i}` : `end ${i}.`));
  const all = toParagraphs(toSentences(lines));
  for (let n = 1; n < lines.length; n++) {
    const some = toParagraphs(toSentences(lines.slice(0, n)));
    some.slice(0, -1).forEach((p, i) => assert.deepEqual(p, all[i]));
  }
});

test("copy text, active sentence and names", () => {
  const paragraphs = toParagraphs(toSentences([seg(0, 0, 1, "A."), seg(1, 5, 6, "B.")]));
  assert.equal(plainText(paragraphs, false), "A.\n\nB.");
  assert.equal(plainText(paragraphs, true), "0:00  A.\n0:05  B.");
  const flat = paragraphs.flatMap((p) => p.sentences);
  assert.equal(sentenceAt(flat, -1), -1);
  assert.equal(sentenceAt(flat, 4), 0);
  assert.equal(sentenceAt(flat, 5), 1);
  assert.equal(jobName({ title: null, url: "https://www.instagram.com/reel/x/", itemIndex: 2, itemCount: 3 }), "instagram.com/reel/x (2 of 3)");
});

test("days group into today, yesterday, this week and months", () => {
  const now = new Date(2026, 11, 23, 12); // a Wednesday
  const at = (y, m, d, h = 9) => dayGroup(new Date(y, m, d, h).toISOString(), now);
  assert.equal(at(2026, 11, 23, 0), "Today");
  assert.equal(at(2026, 11, 24), "Today");
  assert.equal(at(2026, 11, 22, 23), "Yesterday");
  assert.equal(at(2026, 11, 21), "Earlier this week");
  assert.equal(at(2026, 11, 20), "December");
  assert.equal(at(2025, 10, 2), "November 2025");
});

test("Instagram links are found in any text", () => {
  assert.deepEqual(postLinks("see https://www.instagram.com/reel/Ab-1/?igsh=x, and instagram.com/p/q_2."), [
    "https://www.instagram.com/reel/Ab-1/?igsh=x",
    "instagram.com/p/q_2",
  ]);
  assert.deepEqual(postLinks("https://notinstagram.com/reel/a and plain words"), []);
});

test("YouTube video links are found, and pages without one video are not", () => {
  const links = [
    "https://youtu.be/dQw4w9WgXcQ?si=x",
    "https://www.youtube.com/watch?app=desktop&v=dQw4w9WgXcQ&t=3",
    "m.youtube.com/shorts/dQw4w9WgXcQ",
    "https://youtube.com/live/dQw4w9WgXcQ",
  ];
  assert.deepEqual(postLinks(`watch ${links.join(" and ")}.`), links);
  assert.deepEqual(postLinks("https://www.youtube.com/@someone youtube.com/playlist?list=a youtube.com/watch?list=a https://notyoutu.be/dQw4w9WgXcQ"), []);
});

test("the dashboard's totals line", () => {
  const line = (transcripts, seconds, lastWeek) => totals({ transcripts, seconds, lastWeek });
  assert.equal(line(128, 24000, 9), "128 transcripts, 6 h 40 min transcribed, 9 in the last 7 days");
  assert.equal(line(1, 2400, 1), "1 transcript, 40 min transcribed, 1 in the last 7 days");
  assert.equal(line(2, 20, 0), "2 transcripts, under 1 min transcribed, none in the last 7 days");
  assert.equal(line(3, 3600, 3), "3 transcripts, 1 h transcribed, 3 in the last 7 days");
  assert.equal(line(4, 0, 4), "4 transcripts, 4 in the last 7 days");
  assert.equal(line(0, 0, 0), "No transcripts yet");
});
