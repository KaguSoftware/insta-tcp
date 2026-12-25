// node --test src/lib/*.test.mjs
import assert from "node:assert/strict";
import { mock, test } from "node:test";

const opened = [];
globalThis.EventSource = class {
  constructor() {
    this.listeners = {};
    opened.push(Date.now());
    globalThis.source = this;
  }
  addEventListener(name, fn) {
    this.listeners[name] = fn;
  }
  close() {}
};

mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
const { getState, observe, retryDelay, subscribe, whenReady } = await import("./store.ts");

const wait = (ms) => {
  for (let i = 0; i < ms; i += 10) mock.timers.tick(10);
};
const snapshot = () =>
  globalThis.source.listeners.snapshot({ data: JSON.stringify({ jobs: [], folders: [], model: { transcribe: "ready", translate: "ready" }, live: null }) });

test("retries come quickly at first and then back off", () => {
  assert.equal(retryDelay(0, false, 0), 150);
  assert.ok(retryDelay(1, false, 0) > 150);
  assert.equal(retryDelay(30, false, 5000), 1000);
  assert.equal(retryDelay(30, false, 20_000), 8000);
  assert.equal(retryDelay(30, true, 0), 8000);
});

test("a worker that is still starting is not reported lost for ten seconds", async () => {
  subscribe(() => {});
  let ready = false;
  void whenReady().then(() => (ready = true));
  for (let t = 0; t < 9000; t += 50) {
    globalThis.source.onerror?.();
    wait(50);
  }
  assert.equal(getState().lost, false);
  assert.ok(opened[1] <= 250);
  assert.ok(opened.length >= 8);
  wait(1500);
  assert.equal(getState().lost, true);

  globalThis.source.onopen();
  snapshot();
  await Promise.resolve();
  assert.deepEqual([getState().lost, getState().ready, ready], [false, true, true]);

  // After a first connection a drop is reported much sooner, and retried at once.
  const count = opened.length;
  globalThis.source.onerror();
  wait(200);
  assert.equal(opened.length, count + 1);
  globalThis.source.onerror();
  wait(3000);
  assert.equal(getState().lost, true);
});

test("many events at once are one change, in their order", () => {
  let changes = 0;
  const stop = observe(() => changes++);
  const { job, removed } = globalThis.source.listeners;
  const at = (id, second) => ({ id, status: "done", url: null, updatedAt: `2026-01-01T00:00:0${second}.000Z` });
  for (let i = 0; i < 500; i++) job({ data: JSON.stringify(at(`j${i}`, 1)) });
  removed({ data: JSON.stringify({ id: "j3" }) });
  job({ data: JSON.stringify({ ...at("j4", 2), usedAt: "now" }) });
  assert.equal(changes, 0);
  wait(20);
  assert.equal(changes, 1);
  const { jobs } = getState();
  assert.deepEqual([Object.keys(jobs).length, "j3" in jobs, jobs.j4.usedAt], [499, false, "now"]);
  stop();
});
