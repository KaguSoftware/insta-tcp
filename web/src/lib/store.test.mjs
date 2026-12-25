// node --test src/lib/*.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { initial, liveKey, merged, shortcode, withEvent, withJob } from "./store.ts";

const job = (patch) => ({ id: "a", status: "transcribing", translation: "none", updatedAt: "2026-01-01T00:00:02Z", ...patch });
const line = (id, text) => ({ id, start: id, end: id + 1, text, words: [] });
const hear = (s, id, text) => withEvent(s, "segment", { jobId: "a", lang: "original", segment: line(id, text) });

test("an older copy of a job never replaces a newer one", () => {
  const s = withJob(initial, job());
  assert.equal(withJob(s, job({ updatedAt: "2026-01-01T00:00:01Z", status: "queued" })), s);
});

test("lines are upserted by id and forgotten when a run starts over", () => {
  let s = hear(hear(withJob(initial, job()), 0, "one"), 0, "one again");
  assert.deepEqual(s.live[liveKey("a", "original")].map((l) => l.text), ["one again"]);
  s = withJob(s, job({ status: "queued", updatedAt: "2026-01-01T00:00:03Z" }));
  assert.equal(s.live[liveKey("a", "original")], undefined);
});

test("removed takes the job and its lines", () => {
  const s = withEvent(hear(withJob(initial, job()), 0, "one"), "removed", { id: "a" });
  assert.deepEqual([s.jobs, s.live], [{}, {}]);
});

test("a run that restarts on the CPU drops the lines it replaces", () => {
  let s = withJob(initial, job());
  for (const [id, text] of [[0, "a"], [1, "b"], [2, "c"], [0, "A"], [1, "B"]]) s = hear(s, id, text);
  assert.deepEqual(s.live[liveKey("a", "original")].map((l) => l.text), ["A", "B"]);
});

test("a snapshot brings back the lines heard before a reload", () => {
  const live = { jobId: "a", lang: "original", segments: [line(0, "one"), line(1, "two")] };
  const s = hear(withEvent(initial, "snapshot", { jobs: [job()], folders: [], model: {}, live }), 2, "three");
  assert.equal(s.live[liveKey("a", "original")].length, 3);
});

test("a row shown early gives way to the real job, and survives a reconnect", () => {
  const early = job({ id: "sending-1", status: "queued", url: "instagram.com/reel/Ab" });
  const s = { ...initial, jobs: { "sending-1": early } };
  assert.deepEqual(Object.keys(withEvent(s, "snapshot", { jobs: [], folders: [], model: {}, live: null }).jobs), ["sending-1"]);
  const real = job({ id: "b", url: "https://www.instagram.com/reel/Ab/" });
  assert.deepEqual(Object.keys(withJob(s, real).jobs), ["b"]);
});

test("a post is the same post however its address is written", () => {
  assert.equal(shortcode("https://www.instagram.com/reel/Ab-1/?igsh=x"), "Ab-1");
  assert.equal(shortcode("https://instagram.com/someone/reel/Ab-1"), "Ab-1");
  assert.equal(shortcode("https://www.instagram.com/someone/"), null);
  for (const url of ["https://youtu.be/dQw4w9WgXcQ?si=x", "youtube.com/shorts/dQw4w9WgXcQ", "https://www.youtube.com/watch?t=1&v=dQw4w9WgXcQ"]) {
    assert.equal(shortcode(url), "dQw4w9WgXcQ");
  }
  assert.equal(shortcode("https://www.youtube.com/@someone"), null);
});

test("a fetched list gives way to what the page knows now", () => {
  const made = (id, createdAt, usedAt = null) => ({ id, createdAt, usedAt, itemIndex: null });
  const live = [made("a", "2026-01-03"), made("b", "2026-01-02", "now")];
  const found = [made("b", "2026-01-02"), made("c", "2026-01-01"), made("d", "2025-01-01")];
  const unused = merged(live, found, new Set(["d"]), (job) => !job.usedAt);
  assert.deepEqual(unused.map((job) => job.id), ["a", "c"]);
});
