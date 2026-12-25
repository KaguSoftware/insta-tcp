import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import { MIN, restoreBounds } from "../src/bounds.mjs";
import { copyCommand } from "../src/clipboard.mjs";
import { createParser, watchEvents } from "../src/events.mjs";
import * as guards from "../src/guards.mjs";
import { createLog } from "../src/log.mjs";
import { createTracker } from "../src/notify.mjs";
import { layout, runnerEnv, windowsPython } from "../src/paths.mjs";
import { choosePorts, isFree } from "../src/ports.mjs";
import { createSettings, DEFAULTS } from "../src/settings.mjs";
import { slideFiles } from "../src/slides.mjs";

const folder = mkdtempSync(join(tmpdir(), "insa-shell-"));
after(() => rmSync(folder, { recursive: true, force: true }));

const port = 41234;
const app = `http://localhost:${port}`;
const startDir = join(folder, "start");

test("a post's pictures are found in order, and nothing outside its folder", () => {
  const id = "0123456789abcdef0123456789abcdef";
  const media = join(folder, "data", "media", id);
  mkdirSync(media, { recursive: true });
  for (const name of ["slide-10.jpg", "slide-2.jpg", "slide-1.jpg", "thumbnail.jpg", "slide-1.small.jpg", "slide-x.jpg"]) writeFileSync(join(media, name), "");
  assert.deepEqual(slideFiles(folder, id), ["slide-1.jpg", "slide-2.jpg", "slide-10.jpg"].map((name) => join(media, name)));
  for (const other of ["f".repeat(32), `../media/${id}`, `${id}/..`, "", null, [id]]) assert.deepEqual(slideFiles(folder, other), []);
});

test("paths to copy are never part of the command", () => {
  const paths = ["/a/it's $(x).jpg", "/b/2.jpg"];
  const mac = copyCommand(paths, "darwin", {});
  assert.deepEqual(mac.args.slice(-2), paths);
  const win = copyCommand(paths, "win32", {});
  assert.deepEqual(win.extra, { INSA_FILES: paths.join("\n") });
  for (const code of [mac.args[3], ...win.args]) assert.ok(!code.includes("it's"));
});

test("only the app's own address is the app", () => {
  assert.ok(guards.isApp(`${app}/t/abc?x=1`, port));
  for (const url of [
    `http://127.0.0.1:${port}/`,
    `http://localhost:${port + 1}/`,
    `https://localhost:${port}/`,
    `http://localhost.example.com:${port}/`,
    `http://user@localhost:${port}/`,
    `ws://localhost:${port}/`,
    "not a url",
  ]) {
    assert.ok(!guards.isApp(url, port), url);
  }
});

test("nothing leaves the window but the app, the start page and data it made itself", () => {
  const context = { port, startDir };
  const file = (...parts) => pathToFileURL(join(folder, ...parts)).href;
  for (const url of [`${app}/api/jobs`, "data:image/png;base64,AA", `blob:${app}/1-2`, `${file("start", "start.html")}?theme=dark`]) {
    assert.ok(guards.requestAllowed(url, context), url);
  }
  for (const url of [
    "https://example.com/x",
    "http://127.0.0.1:1/",
    "blob:https://example.com/1",
    file("secret.txt"),
    `${file("start")}/../secret.txt`,
    "file://server/share/x",
  ]) {
    assert.ok(!guards.requestAllowed(url, context), url);
  }
});

test("the key goes to the app's address only, and a page's own is removed", () => {
  const context = { port, key: "k".repeat(64) };
  assert.equal(guards.withKey({ Accept: "a" }, `${app}/`, context)["X-Insa-Key"], context.key);
  const elsewhere = guards.withKey({ "x-insa-key": "forged", Accept: "a" }, "https://example.com/", context);
  assert.deepEqual(elsewhere, { Accept: "a" });
  assert.deepEqual(guards.withKey({ "X-INSA-KEY": "forged" }, `${app}/`, context), { "X-Insa-Key": context.key });
});

test("links, permissions, paths and download names", () => {
  assert.equal(guards.externalUrl("https://www.instagram.com/p/x/"), "https://www.instagram.com/p/x/");
  for (const url of ["http://example.com", "file:///c:/x", "https://a:b@example.com", "javascript:alert(1)", "ms-settings:"]) {
    assert.equal(guards.externalUrl(url), null, url);
  }
  assert.ok(guards.permissionAllowed("clipboard-read", `${app}/`, true, port));
  assert.ok(!guards.permissionAllowed("clipboard-read", `${app}/`, false, port));
  assert.ok(!guards.permissionAllowed("geolocation", `${app}/`, true, port));
  assert.ok(!guards.permissionAllowed("clipboard-read", "https://example.com/", true, port));
  assert.equal(guards.openPath("/t/0123abc"), "/t/0123abc");
  assert.equal(guards.openPath("/new"), "/new");
  for (const path of ["/history", "/unsorted", "/highlights", "/f/0123abc"]) assert.equal(guards.openPath(path), path);
  assert.equal(guards.openPath("//example.com"), "/");
  assert.equal(guards.fileName("..\\..\\a:b.txt"), "_.._a_b.txt");
  assert.equal(guards.fileName("con.txt"), "_con.txt");
  assert.equal(guards.fileName(" . "), "transcript");
});

test("the window goes back where it was only while that is on a screen", () => {
  const main = { x: 0, y: 0, width: 1920, height: 1040 };
  const second = { x: 1920, y: 0, width: 1280, height: 1000 };
  const there = { x: 2000, y: 40, width: 900, height: 700 };
  assert.deepEqual(restoreBounds(there, [main, second]), there);
  assert.deepEqual(restoreBounds(there, [main]), { width: 900, height: 700 }, "the second screen is gone");
  assert.deepEqual(restoreBounds({ x: 100, y: -500, width: 900, height: 700 }, [main]), { width: 900, height: 700 });
  assert.deepEqual(restoreBounds({ x: 0, y: 0, width: 200, height: 100 }, [main]), { x: 0, y: 0, ...MIN });
  assert.deepEqual(restoreBounds(null, [main]), { width: 1180, height: 820 });
  assert.deepEqual(restoreBounds({ x: "a" }, [{ x: 0, y: 0, width: 800, height: 600 }]), { width: 800, height: 600 });
});

test("ports are kept while free and replaced when not", async () => {
  const free = async (number) => number !== 41001;
  assert.deepEqual(await choosePorts({ web: 41002, worker: 41003 }, { free }), { web: 41002, worker: 41003 });
  const chosen = await choosePorts({ web: 41001, worker: 41003 }, { free, random: () => 0.5 });
  assert.equal(chosen.web, 45000);
  assert.equal(chosen.worker, 41003);
  const same = await choosePorts({ web: 41005, worker: 41005 }, { free });
  assert.notEqual(same.web, same.worker);
  const wild = await choosePorts({ web: 80, worker: 3000 }, { free: async () => true });
  for (const number of Object.values(wild)) assert.ok(number >= 41000 && number <= 48999);
});

test("a port someone listens on is not free", async () => {
  const server = createServer();
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  assert.equal(await isFree(server.address().port), false);
  await new Promise((done) => server.close(done));
});

test("paths for a checkout, a Windows install and a Mac", () => {
  const dev = layout({ platform: "win32", packaged: false, repo: "C:\\r", env: {} });
  assert.equal(dev.home, "C:\\r");
  assert.equal(dev.shell, "C:\\r\\shell");
  const win = layout({ platform: "win32", packaged: true, execPath: "D:\\insa\\app\\insa-url.exe", env: { INSA_HOME: "x" } });
  assert.equal(win.root, "D:\\insa\\app");
  assert.equal(win.home, "D:\\insa");
  const mac = layout({
    platform: "darwin",
    packaged: true,
    execPath: "/Applications/insa-url.app/Contents/MacOS/insa-url",
    resourcesPath: "/Applications/insa-url.app/Contents/Resources",
    appData: "/Users/a/Library/Application Support",
    env: {},
  });
  assert.equal(mac.root, "/Applications/insa-url.app/Contents/Resources/payload");
  assert.equal(mac.home, "/Users/a/Library/Application Support/insa-url");
  assert.equal(mac.appPath, "/Applications/insa-url.app");
  assert.equal(windowsPython("D:\\insa", "D:\\insa\\app", () => "\uFEFFvenv-1a\r\n"), "D:\\insa\\runtime\\venv-1a\\Scripts\\python.exe");
  assert.equal(windowsPython("D:\\insa", "D:\\insa\\app", () => "..\\evil"), null);
});

test("the runner's environment", () => {
  const env = runnerEnv({
    env: { PATH: "p", INSA_PYTHON: "old", NODE_OPTIONS: "--x", ELECTRON_NO_ASAR: "1", PYTHONPATH: "y" },
    home: "C:\\h",
    shell: "C:\\h\\shell",
    python: null,
    ports: { web: 41000, worker: 41001 },
    key: "k",
    platform: "win32",
  });
  assert.deepEqual(env, {
    PATH: "p",
    ELECTRON_RUN_AS_NODE: "1",
    INSA_HOME: "C:\\h",
    INSA_APP_PORT: "41000",
    INSA_WORKER_PORT: "41001",
    INSA_APP_KEY: "k",
    NODE_COMPILE_CACHE: "C:\\h\\shell\\compile-cache",
  });
});

test("settings survive a restart and a damaged file", () => {
  const file = join(folder, "settings.json");
  createSettings(file).set({ closeToTray: false, theme: "light" });
  const again = createSettings(file);
  assert.equal(again.get("closeToTray"), false);
  assert.equal(again.get("theme"), "light");
  writeFileSync(file, "{ nonsense");
  assert.equal(createSettings(file).get("closeToTray"), DEFAULTS.closeToTray);
});

test("the log hides the key and starts over when full", () => {
  const file = join(folder, "app.log");
  const log = createLog(file, { limit: 200 });
  log.hide("topsecret");
  log("the key is topsecret");
  assert.doesNotMatch(readFileSync(file, "utf8"), /topsecret/);
  for (let i = 0; i < 10; i++) log("x".repeat(50));
  assert.ok(readFileSync(file, "utf8").length <= 200);
  assert.ok(readFileSync(`${file}.1`, "utf8").length <= 200);
});

test("events are read whole, however they are cut", () => {
  const got = [];
  const feed = createParser((name, data) => got.push([name, data]));
  const text = ': ping\n\nevent: job\ndata: {"id":"a"}\n\nevent: removed\r\ndata: {"id":"b"}\r\n\r\nevent: job\ndata: broken\n\n';
  for (const piece of text.match(/.{1,7}/gs)) feed(piece);
  assert.deepEqual(got, [["job", { id: "a" }], ["removed", { id: "b" }]]);
});

test("the stream is asked for with the key and comes back after a break", async () => {
  let asked = 0;
  const server = createServer((req, res) => {
    assert.equal(req.headers["x-insa-key"], "key");
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(`event: job\ndata: ${++asked}\n\n`);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const got = [];
  let close;
  await new Promise((done) => {
    close = watchEvents({
      port: server.address().port,
      key: "key",
      retryMs: 5,
      take: (_, data) => got.push(data) === 2 && done(),
    });
  });
  close();
  server.closeAllConnections();
  server.close();
  assert.deepEqual(got.slice(0, 2), [1, 2]);
});

const job = (id, status, more = {}) => ({
  id,
  status,
  url: `https://www.instagram.com/p/${id}/`,
  itemCount: null,
  title: `Title ${id}`,
  author: null,
  progress: null,
  translation: "none",
  error: null,
  ...more,
});

test("a job that was running and finishes is told once", () => {
  const tracker = createTracker();
  assert.deepEqual(tracker.take("job", job("early", "done")), []);
  assert.deepEqual(tracker.take("snapshot", { jobs: [job("old", "done"), job("a", "queued")] }), []);
  assert.deepEqual(tracker.take("job", job("old", "done")), []);
  assert.deepEqual(tracker.take("job", job("a", "transcribing", { progress: 0.4 })), []);
  assert.equal(tracker.progress(), 0.4);
  assert.equal(tracker.tooltip(), "insa-url: transcribing 40%");
  assert.deepEqual(tracker.take("job", job("a", "done")), [{ jobId: "a", title: "Transcript ready", body: "Title a" }]);
  assert.deepEqual(tracker.take("job", job("a", "done")), []);
  assert.equal(tracker.progress(), -1);
  assert.equal(tracker.tooltip(), "insa-url");
});

test("a failure is told too, a cancel is not, and news missed in a gap arrives", () => {
  const tracker = createTracker();
  tracker.take("snapshot", { jobs: [job("a", "queued"), job("b", "queued")] });
  assert.equal(tracker.progress(), 2);
  assert.equal(tracker.tooltip(), "insa-url: 2 waiting");
  const failed = job("a", "error", { error: { message: "The post is private." } });
  assert.deepEqual(tracker.take("job", failed), [
    { jobId: "a", title: "Transcription failed", body: "Title a\nThe post is private." },
  ]);
  assert.deepEqual(tracker.take("job", job("b", "cancelled")), []);
  tracker.take("job", job("c", "downloading"));
  tracker.take("job", job("c", "downloading"));
  assert.equal(tracker.take("snapshot", { jobs: [job("c", "done")] }).length, 1);
});

test("the jobs of one post are told together", () => {
  const tracker = createTracker();
  const post = { url: "https://www.instagram.com/p/x/", itemCount: 3 };
  tracker.take("snapshot", { jobs: [] });
  for (const id of ["1", "2", "3"]) tracker.take("job", job(id, "queued", post));
  assert.deepEqual(tracker.take("job", job("1", "done", post)), []);
  assert.deepEqual(tracker.take("job", job("2", "done", post)), []);
  assert.deepEqual(tracker.take("job", job("3", "done", post)), [
    { jobId: "1", title: "Transcript ready", body: "Title 1 and 2 more" },
  ]);
  // A sibling that is removed no longer holds the others back.
  for (const id of ["4", "5"]) tracker.take("job", job(id, "queued", { ...post, url: "u" }));
  assert.deepEqual(tracker.take("job", job("4", "done", { ...post, url: "u" })), []);
  assert.equal(tracker.take("removed", { id: "5" }).length, 1);
});
