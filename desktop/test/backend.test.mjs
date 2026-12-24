import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { createBackend } from "../src/backend.mjs";

function setup(options = {}) {
  const runners = [];
  const heard = [];
  const killed = [];
  const fresh = [];
  let clock = 0;
  const spawnRunner = (current) => {
    const child = new EventEmitter();
    Object.assign(child, { current, pid: 100 + runners.length, exitCode: null, signalCode: null, connected: true, sent: [] });
    child.send = (message) => child.sent.push(message);
    child.exit = (code = 1) => {
      child.exitCode = code;
      child.emit("exit", code, null);
    };
    runners.push(child);
    return child;
  };
  let keys = 0;
  const backend = createBackend({
    spawnRunner,
    choosePorts: async (again) => {
      fresh.push(again);
      return { web: 41000 + fresh.length, worker: 42000 };
    },
    makeKey: () => `key${++keys}`,
    killTree: (pid) => killed.push(pid),
    now: () => clock,
    on: {
      web: ({ port, key }) => heard.push(["web", port, key]),
      ready: () => heard.push(["ready"]),
      failed: (message) => heard.push(["failed", message]),
      quit: () => heard.push(["quit"]),
    },
    ...options,
  });
  const settle = () => new Promise((done) => setImmediate(done));
  return { backend, runners, heard, killed, fresh, settle, later: (ms) => (clock += ms) };
}

test("the page is shown with this start's port and key", async () => {
  const it = setup();
  await it.backend.start();
  it.runners[0].emit("message", { type: "web" });
  it.runners[0].emit("message", { type: "ready" });
  assert.deepEqual(it.heard, [["web", 41001, "key1"], ["ready"]]);
});

test("a crash is restarted once, then shown", async () => {
  const it = setup();
  await it.backend.start();
  it.runners[0].emit("message", { type: "web" });
  it.runners[0].emit("message", { type: "failed", message: "It stopped." });
  it.runners[0].exit();
  await it.settle();
  assert.equal(it.runners.length, 2);
  it.runners[1].emit("message", { type: "web" });
  it.runners[1].exit();
  await it.settle();
  assert.equal(it.runners.length, 2);
  assert.deepEqual(it.heard.at(-1), ["failed", "insa-url stopped unexpectedly."]);
  await it.backend.retry();
  assert.equal(it.runners.length, 3);
});

test("after running well for a while, a crash counts as the first again", async () => {
  const it = setup();
  await it.backend.start();
  for (let i = 0; i < 3; i++) {
    it.runners[i].emit("message", { type: "web" });
    it.later(11 * 60_000);
    it.runners[i].exit();
    await it.settle();
  }
  assert.equal(it.runners.length, 4);
});

test("a start that says why it failed is not tried again", async () => {
  const it = setup();
  await it.backend.start();
  it.runners[0].emit("message", { type: "failed", message: "The speech packages are not installed." });
  it.runners[0].exit();
  await it.settle();
  assert.equal(it.runners.length, 1);
  assert.deepEqual(it.heard, [["failed", "The speech packages are not installed."]]);
});

test("a taken port is answered with new ports, a few times", async () => {
  const it = setup();
  await it.backend.start();
  for (let i = 0; i < 3; i++) {
    it.runners[i].emit("message", { type: "failed", message: "Port taken.", reason: "port" });
    it.runners[i].exit();
    await it.settle();
  }
  assert.deepEqual(it.fresh, [false, true, true]);
  assert.deepEqual(it.heard, [["failed", "Port taken."]]);
});

test("quitting for an update is not a crash", async () => {
  const it = setup();
  await it.backend.start();
  it.runners[0].emit("message", { type: "web" });
  it.runners[0].emit("message", { type: "quit" });
  it.runners[0].exit(0);
  await it.settle();
  assert.equal(it.runners.length, 1);
  assert.deepEqual(it.heard.at(-1), ["quit"]);
});

test("stopping asks first and waits", async () => {
  const it = setup();
  await it.backend.start();
  const stopped = it.backend.stop();
  assert.deepEqual(it.runners[0].sent, [{ type: "stop" }]);
  it.runners[0].exit(0);
  await stopped;
  await it.settle();
  assert.deepEqual(it.killed, []);
  assert.equal(it.runners.length, 1);
});

test("a runner that does not stop is killed, by its own id", async () => {
  const it = setup({ stopWaitMs: 5 });
  await it.backend.start();
  await it.backend.stop();
  assert.deepEqual(it.killed, [100]);
});
