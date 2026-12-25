// node --test src/lib/*.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { createTranscriptCache } from "./cache.ts";

const job = (id, patch) => ({ id, status: "done", translation: "none", updatedAt: "1", ...patch });
const text = (id, words = "hi") => ({ jobId: id, language: "en", original: [{ id: 0, start: 0, end: 1, text: words, words: [] }], english: null });

function cache(options, words) {
  const asked = [];
  const made = createTranscriptCache(async (id) => (asked.push(id), text(id, words)), options);
  return { ...made, asked };
}

const state = (jobs, hidden = []) => ({ jobs: Object.fromEntries(jobs.map((j) => [j.id, j])), hidden: new Set(hidden) });

test("a transcript read once is there at once, and asked for once", async () => {
  const c = cache();
  assert.equal(c.peek(job("a")), null);
  const [one, two] = [c.load(job("a")), c.load(job("a"))];
  assert.equal(one, two);
  await one;
  assert.equal(c.peek(job("a")).jobId, "a");
  await c.load(job("a"));
  assert.deepEqual(c.asked, ["a"]);
});

test("unfinished jobs are never kept", async () => {
  const c = cache();
  await c.load(job("a", { status: "transcribing" }));
  assert.equal(c.peek(job("a")), null);
});

test("a change of updatedAt or of the translation misses", async () => {
  const c = cache();
  await c.load(job("a"));
  assert.equal(c.peek(job("a", { updatedAt: "2" })), null);
  assert.equal(c.peek(job("a", { translation: "queued" })), null);
  assert.equal(c.peek(job("a", { status: "queued" })), null);
});

test("the one used longest ago goes first, by count and by size", async () => {
  const c = cache({ entries: 2 });
  await c.load(job("a"));
  await c.load(job("b"));
  c.peek(job("a"));
  await c.load(job("c"));
  assert.deepEqual(["a", "b", "c"].map((id) => Boolean(c.peek(job(id)))), [true, false, true]);

  const big = cache({ size: 300 }, "x".repeat(100));
  await big.load(job("a"));
  await big.load(job("b"));
  assert.deepEqual([Boolean(big.peek(job("a"))), Boolean(big.peek(job("b")))], [false, true]);
});

for (const [name, after] of [
  ["retried", state([job("a", { status: "queued" })])],
  ["translated", state([job("a", { translation: "queued" })])],
  ["deleted here", state([job("a")], ["a"])],
  ["removed", state([])],
  ["changed", state([job("a", { updatedAt: "2" })])],
  ["read for on-screen text", state([job("a", { screen: "queued" })])],
]) {
  test(`dropped when the job is ${name}`, async () => {
    const c = cache();
    await c.load(job("a"));
    c.sync(after, state([job("a")]));
    assert.equal(c.peek(job("a")), null);
  });
}

test("news about other jobs, or a job the store never held, leaves it", async () => {
  const c = cache();
  await c.load(job("a"));
  c.sync(state([job("b")]), state([]));
  assert.ok(c.peek(job("a")));
});

test("an answer overtaken by a change is not stored", async () => {
  const c = cache();
  const loading = c.load(job("a"));
  c.sync(state([job("a", { status: "queued" })]), state([job("a")]));
  await loading;
  assert.equal(c.peek(job("a")), null);
});

test("a failed request is tried again", async () => {
  let fail = true;
  const c = createTranscriptCache(async (id) => {
    if (fail) throw new Error("no");
    return text(id);
  });
  await assert.rejects(c.load(job("a")));
  fail = false;
  assert.equal((await c.load(job("a"))).jobId, "a");
});
