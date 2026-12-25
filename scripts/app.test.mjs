// The runner's app mode, with stand-ins for the web server and the worker that behave as
// they do: both want the key, and the worker leaves when its input closes.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { answers, appParts, busy, startApp } from "./app.mjs";

const folder = mkdtempSync(join(tmpdir(), "insa-app-"));
after(() => rmSync(folder, { recursive: true, force: true }));

const KEY = "a".repeat(64);
const FAKE = join(folder, "fake.cjs");
writeFileSync(
  FAKE,
  `
const { createServer } = require("node:http");
const { writeFileSync } = require("node:fs");
const [role, folder] = process.argv.slice(2);
const env = process.env;
const port = Number(role === "web" ? env.INSA_APP_PORT : env.INSA_PORT);
writeFileSync(folder + "/" + role + "-" + env.INSA_APP_PORT + ".json", JSON.stringify({ pid: process.pid, env }));
const delay = Number(env.FAKE_DELAY || 0);
setTimeout(() => createServer((req, res) => {
  res.writeHead(req.headers["x-insa-key"] === env.INSA_APP_KEY ? 200 : 403).end();
}).listen(port, "127.0.0.1"), delay);
if (role === "worker") {
  process.stdin.on("end", () => {
    writeFileSync(folder + "/ended-" + env.INSA_APP_PORT, "yes");
    process.exit(0);
  }).resume();
}
process.on("SIGTERM", () => process.exit(0));
`,
);

const freePort = () =>
  new Promise((done) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });

async function launch({ workerDelay = 0, env = {}, parts = {} } = {}) {
  const webPort = await freePort();
  const workerPort = await freePort();
  const sent = [];
  const waiting = [];
  const spec = (role, extra) => ({ command: process.execPath, args: [FAKE, role, folder], cwd: folder, ...extra });
  const app = startApp({
    root: folder,
    env: { ...process.env, INSA_APP_PORT: String(webPort), INSA_WORKER_PORT: String(workerPort), INSA_APP_KEY: KEY, ...env },
    parts: { web: spec("web"), worker: spec("worker", { env: { FAKE_DELAY: String(workerDelay) } }), ...parts },
    log: () => {},
    send: (message) => {
      sent.push({ ...message, at: Date.now() });
      waiting.splice(0).forEach((look) => look());
    },
  });
  const got = (type) =>
    new Promise((done) => {
      const look = () => (sent.some((m) => m.type === type) ? done(sent.find((m) => m.type === type)) : waiting.push(look));
      look();
    });
  const told = (role) => JSON.parse(readFileSync(join(folder, `${role}-${webPort}.json`), "utf8"));
  return { app, sent, got, told, webPort, workerPort };
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("web is told before the worker is up, then ready, and stop leaves nothing", async () => {
  const it = await launch({ workerDelay: 600 });
  const web = await it.got("web");
  const ready = await it.got("ready");
  assert.ok(ready.at - web.at > 100, "the page is not held back for the worker");
  const worker = it.told("worker");
  assert.equal(worker.env.INSA_LIFELINE, "1");
  assert.equal(worker.env.INSA_APP_KEY, KEY);
  assert.equal(worker.env.INSA_PORT, String(it.workerPort));
  assert.equal(worker.env.INSA_APP_PORT, String(it.webPort));
  const server = it.told("web").env;
  assert.equal(server.INSA_WORKER_PORT, String(it.workerPort));
  assert.ok(server.INSA_GATEWAY_PIPE && server.INSA_UPDATE_PIPE && server.INSA_CLAUDE_PIPE);
  assert.equal(await it.app.stop(0), 0);
  assert.ok(existsSync(join(folder, `ended-${it.webPort}`)), "the worker was asked through its input");
  assert.ok(!alive(worker.pid) && !alive(it.told("web").pid));
  assert.deepEqual(
    it.sent.map((m) => m.type),
    ["web", "ready"],
  );
});

test("a part that dies is told in a plain sentence, and the rest is stopped", async () => {
  const it = await launch();
  await it.got("ready");
  process.kill(it.told("worker").pid);
  const failed = await it.got("failed");
  assert.equal(failed.message, "The part of insa-url that transcribes stopped.");
  assert.equal(failed.reason, undefined);
  assert.equal(await it.app.done, 1);
  assert.ok(!alive(it.told("web").pid));
});

test("a port taken before the start is reported as such, and nothing is started", async () => {
  const webPort = await freePort();
  const other = createServer();
  await new Promise((done) => other.listen(webPort, "127.0.0.1", done));
  const sent = [];
  const app = startApp({
    root: folder,
    env: { INSA_APP_PORT: String(webPort), INSA_WORKER_PORT: String(await freePort()), INSA_APP_KEY: KEY },
    parts: {},
    send: (message) => sent.push(message),
  });
  assert.equal(await app.done, 1);
  other.close();
  assert.equal(sent[0].type, "failed");
  assert.equal(sent[0].reason, "port");
});

test("without a key or with a missing part it does not start", async () => {
  const sent = [];
  const send = (message) => sent.push(message);
  await startApp({ root: folder, env: {}, parts: {}, send }).done;
  const env = { INSA_APP_PORT: "41999", INSA_WORKER_PORT: "41998", INSA_APP_KEY: KEY };
  await startApp({ root: folder, env, parts: appParts(folder, env, { webPort: 41999, workerPort: 41998 }), send }).done;
  assert.deepEqual(
    sent.map((m) => m.type),
    ["failed", "failed"],
  );
  assert.equal(sent[1].message, "Part of insa-url is missing.");
});

test("an optional part may stop", async () => {
  const it = await launch({ parts: { phone: { command: process.execPath, args: ["-e", "process.exit(3)"], cwd: folder } } });
  await it.got("ready");
  await new Promise((done) => setTimeout(done, 300));
  assert.ok(!it.sent.some((m) => m.type === "failed"));
  await it.app.stop(0);
});

test("the key is only sent to a server that refuses a request without it", async () => {
  const keys = [];
  const open = createServer((req, res) => {
    keys.push(req.headers["x-insa-key"]);
    res.end();
  });
  await new Promise((done) => open.listen(0, "127.0.0.1", done));
  assert.equal(await answers(`http://127.0.0.1:${open.address().port}/`, KEY), false);
  assert.deepEqual(keys, [undefined]);
  assert.equal(await busy(open.address().port), true);
  open.close();
});
