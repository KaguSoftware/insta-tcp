// The updater without a network: releases are served from memory, and nothing is run.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { compareVersions, createUpdater, releaseSource } from "./update.mjs";

const folder = mkdtempSync(join(tmpdir(), "insa-update-"));
after(() => rmSync(folder, { recursive: true, force: true }));

const DOWNLOADS = "https://github.com/KaguSoftware/insta-tcp/releases/download";
const EXE = "insa-url-windows.exe";
const sha = (text) => createHash("sha256").update(text).digest("hex");

/** A release as GitHub describes it, and a fetch that serves it. */
function github({ version = "0.2.0", name = EXE, body = "new installer", sum = sha(body), url, redirect, digest } = {}) {
  const asked = [];
  const files = { [name]: body, [`${name}.sha256`]: `${sum}  ${name}\n` };
  const assets = Object.keys(files).map((file) => ({
    name: file,
    size: files[file].length,
    digest: file === name ? digest : undefined,
    browser_download_url: file === name && url ? url : `${DOWNLOADS}/v${version}/${file}`,
  }));
  const fetch = async (at, options) => {
    asked.push({ url: at, headers: options.headers });
    if (at.endsWith("/releases/latest")) return new Response(JSON.stringify({ tag_name: `v${version}`, assets }));
    const file = at.split("/").pop();
    if (redirect && file === name && at.startsWith(DOWNLOADS)) {
      return new Response(null, { status: 302, headers: { location: redirect } });
    }
    return new Response(files[file] ?? files[name]);
  };
  return { fetch, asked };
}

const offline = async () => {
  throw new TypeError("fetch failed");
};

let installs = 0;
function setup({ fetch = github().fetch, platform = "win32", version = "0.1.1", env = { INSA_PYTHON: "python" }, ...rest } = {}) {
  const home = rest.home ?? join(folder, `home-${installs++}`);
  const root = join(home, "app");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "VERSION"), `${version}\n`);
  const temp = join(home, "temp");
  mkdirSync(temp, { recursive: true });
  const spawned = [];
  const quits = [];
  const spawn = (command, args, options) => {
    const child = new EventEmitter();
    child.unref = () => {};
    spawned.push({ command, args, options, child });
    queueMicrotask(() => child.emit("spawn"));
    return child;
  };
  const updater = createUpdater({
    root,
    home,
    env,
    platform,
    fetch,
    spawn,
    temp,
    userHome: home,
    running: async () => 0,
    quit: () => quits.push(true),
    quitDelayMs: 0,
    ...rest,
  });
  const call = (method, path, body) => updater.control(method, path, body);
  const state = async () => (await call("GET", "/update")).body;
  const check = async () => {
    await call("POST", "/update/check");
    await updater.idle();
    return state();
  };
  const downloaded = (name = EXE, of = "0.2.0") => join(home, "updates", of, name);
  return { updater, home, root, call, state, check, downloaded, spawned, quits };
}

test("versions compare as numbers, and anything else is never newer", () => {
  assert.ok(compareVersions("0.10.0", "0.9.9") > 0);
  assert.ok(compareVersions("1.0.0", "0.99.99") > 0);
  assert.equal(compareVersions("0.1.1", "0.1.1"), 0);
  assert.ok(compareVersions("0.1.0", "0.1.1") < 0);
  for (const odd of ["0.2", "0.2.0-beta", "v0.2.0", "00.2.0", "", "1.2.3.4"]) assert.equal(compareVersions(odd, "0.1.0"), 0, odd);
});

test("a newer release is downloaded, checked and offered, naming only the app", async () => {
  const source = github();
  const app = setup({ fetch: source.fetch });
  const found = await app.check();
  assert.equal(found.state, "ready");
  assert.equal(found.latest, "0.2.0");
  assert.equal(found.error, null);
  assert.ok(found.checkedAt);
  assert.equal(readFileSync(app.downloaded(), "utf8"), "new installer");
  assert.ok(!existsSync(`${app.downloaded()}.part`));
  for (const request of source.asked) assert.deepEqual(request.headers, { "User-Agent": "insa-url" });
});

test("a good download is used again", async () => {
  const source = github();
  const app = setup({ fetch: source.fetch });
  await app.check();
  await app.check();
  assert.equal(source.asked.filter((request) => request.url.endsWith(`/${EXE}`)).length, 1);
});

test("the same or an older release is left alone", async () => {
  for (const version of ["0.1.1", "0.1.0"]) {
    const source = github({ version });
    const app = setup({ fetch: source.fetch });
    const found = await app.check();
    assert.equal(found.state, "idle", version);
    assert.equal(found.latest, version);
    assert.equal(source.asked.length, 1, "nothing is downloaded");
    assert.equal((await app.call("POST", "/update/install")).status, 409);
  }
});

test("being offline is silent in an automatic check and told in a manual one", async () => {
  const app = setup({ fetch: offline, firstCheckMs: 1 });
  app.updater.start();
  await new Promise((done) => setTimeout(done, 50));
  await app.updater.idle();
  assert.equal((await app.state()).error, null);
  assert.equal((await app.check()).error.code, "network");
  app.updater.close();
});

test("switched off, nothing is looked up, and the choice survives a restart", async () => {
  const source = github();
  const app = setup({ fetch: source.fetch, firstCheckMs: 1 });
  assert.equal((await app.call("PUT", "/update", { auto: "no" })).status, 400);
  assert.equal((await app.call("PUT", "/update", { auto: false })).body.auto, false);
  app.updater.start();
  await new Promise((done) => setTimeout(done, 50));
  assert.equal(source.asked.length, 0);
  app.updater.close();
  const again = setup({ home: app.home, fetch: source.fetch });
  assert.equal((await again.state()).auto, false);
  assert.ok(!existsSync(join(app.home, "data", "update.json.tmp")));
});

test("a download that does not match its checksum is deleted", async () => {
  const app = setup({ fetch: github({ sum: sha("something else") }).fetch });
  const found = await app.check();
  assert.equal(found.state, "idle");
  assert.equal(found.error.code, "update_failed");
  assert.deepEqual(readdirSync(join(app.home, "updates", "0.2.0")), []);
});

test("GitHub's own digest has to agree with the published checksum", async () => {
  const app = setup({ fetch: github({ digest: `sha256:${sha("other")}` }).fetch });
  assert.equal((await app.check()).error.code, "update_failed");
  assert.ok(!existsSync(app.downloaded()));
});

test("files anywhere but in this repository's release are refused", async () => {
  for (const url of [
    "https://example.com/insa-url-windows.exe",
    "https://github.com/someone/insta-tcp/releases/download/v0.2.0/insa-url-windows.exe",
    `${DOWNLOADS}/v0.1.0/${EXE}`,
    `http://github.com/KaguSoftware/insta-tcp/releases/download/v0.2.0/${EXE}`,
  ]) {
    const source = github({ url });
    const app = setup({ fetch: source.fetch });
    assert.equal((await app.check()).error.code, "update_failed", url);
    assert.ok(!source.asked.some((request) => request.url === url), url);
  }
});

test("redirects stay on GitHub and on https", async () => {
  for (const redirect of ["https://example.com/x.exe", "http://objects.githubusercontent.com/x.exe", "https://githubusercontent.com.evil.example/x.exe"]) {
    const source = github({ redirect });
    const app = setup({ fetch: source.fetch });
    assert.equal((await app.check()).state, "idle", redirect);
    assert.ok(!source.asked.some((request) => request.url === redirect));
  }
  const fine = setup({ fetch: github({ redirect: "https://release-assets.githubusercontent.com/x/insa-url-windows.exe" }).fetch });
  assert.equal((await fine.check()).state, "ready");
});

test("only a server on this computer can stand in for GitHub", () => {
  assert.equal(releaseSource({ INSA_UPDATE_SOURCE: "http://127.0.0.1:4000" }).local, "http://127.0.0.1:4000");
  for (const value of ["http://example.com:4000", "http://127.0.0.1.example.com:80", "http://127.0.0.1:4000@example.com", "file:///tmp/x"]) {
    const source = releaseSource({ INSA_UPDATE_SOURCE: value });
    assert.equal(source.local, null, value);
    assert.ok(source.downloads.startsWith("https://github.com/"), value);
  }
});

test("installing copies the setup file away and tells it what to wait for", async () => {
  const app = setup({ pids: [111, 222] });
  await app.check();
  const reply = await app.call("POST", "/update/install");
  assert.equal(reply.status, 202);
  assert.equal(reply.body.state, "installing");
  const [{ command, args, options }] = app.spawned;
  assert.ok(command.startsWith(join(app.home, "temp", "insa-url-update-")));
  assert.equal(readFileSync(command, "utf8"), "new installer");
  assert.deepEqual(args, ["--update", "--dir", app.home, "--wait", "111", "--wait", "222"]);
  assert.equal(options.detached, true);
  assert.equal(options.env.INSA_PYTHON, undefined);
  await new Promise((done) => setTimeout(done, 20));
  assert.equal(app.quits.length, 1);
  assert.equal((await app.call("POST", "/update/install")).status, 409);
});

test("nothing is installed while something is running, or when that cannot be told", async () => {
  const cases = [
    [async () => 1, 409, "busy"],
    [async () => null, 503, "update_failed"],
    [async () => Promise.reject(new Error("no worker")), 503, "update_failed"],
  ];
  for (const [running, status, code] of cases) {
    const app = setup({ running });
    await app.check();
    const reply = await app.call("POST", "/update/install");
    assert.equal(reply.status, status);
    assert.equal(reply.body.error.code, code);
    assert.equal(app.spawned.length, 0);
    assert.equal((await app.state()).state, "ready");
  }
});

test("a download changed after it was checked is never run", async () => {
  const app = setup();
  await app.check();
  writeFileSync(app.downloaded(), "tampered");
  assert.equal((await app.call("POST", "/update/install")).body.error.code, "update_failed");
  assert.equal(app.spawned.length, 0);
  assert.ok(!existsSync(app.downloaded()));
});

test("after a restart a failed install is reported and a good one is tidied up", async () => {
  const app = setup();
  await app.check();
  await app.call("POST", "/update/install");
  app.updater.close();
  const helper = JSON.parse(readFileSync(join(app.home, "data", "update.json"), "utf8")).helper;
  writeFileSync(join(app.home, "data", "update-result.txt"), "\uFEFFThe setup file is damaged.\r\n");
  const failed = setup({ home: app.home });
  const { error } = await failed.state();
  assert.equal(error.code, "update_failed");
  assert.match(error.message, /The setup file is damaged\./);
  assert.ok(!existsSync(helper));
  assert.ok(existsSync(app.downloaded()), "kept for another try");
  // It stays until something is done about it.
  assert.equal((await setup({ home: app.home }).state()).error.code, "update_failed");

  await failed.check();
  await failed.call("POST", "/update/install");
  failed.updater.close();
  const done = setup({ home: app.home, version: "0.2.0" });
  assert.equal((await done.state()).error, null);
  assert.ok(!existsSync(join(app.home, "updates", "0.2.0")));
});

test("on a Mac the verified installer runs on its own, and a failure is recorded", async () => {
  const body = '#!/bin/bash\nVERSION="0.2.0"\n';
  const app = setup({ platform: "darwin", fetch: github({ name: "install.sh", body }).fetch });
  app.updater.close();
  const mac = setup({ home: app.home, platform: "darwin", fetch: github({ name: "install.sh", body }).fetch });
  assert.equal((await mac.check()).state, "ready");
  assert.equal((await mac.call("POST", "/update/install")).status, 202);
  const [{ command, args, options, child }] = mac.spawned;
  assert.equal(command, "/bin/bash");
  assert.ok(args.includes(mac.downloaded("install.sh")));
  assert.equal(options.detached, true);
  assert.equal(options.env.INSA_UPDATE, "1");
  writeFileSync(join(mac.home, "data", "update-result.txt"), "The download did not finish.");
  child.emit("exit", 1);
  const after = await mac.state();
  assert.equal(after.state, "ready");
  assert.match(after.error.message, /did not finish/);
  assert.equal(mac.quits.length, 0, "the installer stops the app itself");
});

test("an installer for another version is not offered", async () => {
  const body = 'VERSION="0.1.0"\n';
  const app = setup({ platform: "darwin", fetch: github({ name: "install.sh", body }).fetch });
  assert.equal((await app.check()).error.code, "update_failed");
  assert.ok(!existsSync(app.downloaded("install.sh")));
});

test("a development copy does not update itself", async () => {
  const source = github();
  const app = setup({ env: {}, fetch: source.fetch, firstCheckMs: 1 });
  app.updater.start();
  await new Promise((done) => setTimeout(done, 30));
  assert.equal((await app.state()).supported, false);
  for (const [method, path] of [["PUT", "/update"], ["POST", "/update/check"], ["POST", "/update/install"]]) {
    const reply = await app.call(method, path, { auto: true });
    assert.equal(reply.status, 409);
    assert.equal(reply.body.error.code, "not_ready");
  }
  assert.equal(source.asked.length, 0);
});

test("the reopened app gets nothing that would make it start as plain Node", async () => {
  const env = {
    INSA_PYTHON: "python",
    PATH: "p",
    ELECTRON_RUN_AS_NODE: "1",
    ELECTRON_NO_ASAR: "1",
    NODE_COMPILE_CACHE: "c",
    NODE_OPTIONS: "--x",
    INSA_APP_KEY: "k",
    INSA_APP_PORT: "41000",
    INSA_WORKER_PORT: "41001",
    INSA_LIFELINE: "1",
  };
  const app = setup({ env });
  await app.check();
  await app.call("POST", "/update/install");
  app.updater.close();
  assert.deepEqual(app.spawned[0].options.env, { PATH: "p" });
});

test("on a Mac the installer is told where the app is", async () => {
  const body = 'VERSION="0.2.0"\n';
  const source = github({ name: "install.sh", body });
  const env = { INSA_PYTHON: "python", INSA_APP_PATH: "/Applications/insa-url.app" };
  const app = setup({ platform: "darwin", env, fetch: source.fetch });
  await app.check();
  await app.call("POST", "/update/install");
  app.updater.close();
  const [{ args, options }] = app.spawned;
  assert.equal(options.env.INSA_APP_PATH, "/Applications/insa-url.app");
  assert.equal(args.at(-1), "/Applications/insa-url.app");
  assert.doesNotMatch(args[1], /insa\.sh/);
});
