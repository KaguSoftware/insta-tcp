// Claude access, asked the way Claude Code asks, with a stand-in worker. The real
// `claude` command is never run here.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { claudeSpawn, createClaude, findClaude, findFolder, runClaude } from "./claude.mjs";

const folder = mkdtempSync(join(tmpdir(), "insa-claude-"));
const servers = [];
const asked = [];
let worker;
let files = 0;

const FOLDERS = [
  { id: "f1", name: "Software", parentId: null },
  { id: "f2", name: "Front end", parentId: "f1" },
  { id: "f3", name: "Ideas", parentId: null },
  { id: "f4", name: "Ideas", parentId: "f1" },
];
const texts = { a: "# A\n\nfirst words", b: `# B\n\n${"long line of words\n".repeat(5000)}`, c: "# C\n\nthird" };
const job = (id, extra) => ({ id, title: `Title ${id}`, status: "done", url: `https://www.instagram.com/reel/${id}/`, createdAt: "2026-01-02T03:04:05Z", folderId: "f2", ...extra });

before(async () => {
  worker = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
      const url = new URL(req.url, "http://worker");
      asked.push({ method: req.method, url: req.url, headers: req.headers, body });
      const reply = (value, status = 200) => res.writeHead(status).end(JSON.stringify(value));
      if (url.pathname === "/api/folders") return reply({ folders: FOLDERS });
      if (url.pathname === "/api/stats") return reply({ transcripts: 3, unsorted: 1, folders: { f2: 2 } });
      if (url.pathname === "/api/jobs") return reply({ jobs: [job("a", { note: "mine" })], total: 3 });
      if (url.pathname === "/api/text") return reply({ text: texts[body.ids[0]], count: 1 });
      if (url.pathname === "/api/jobs/batch") return reply({ jobs: [job("a")] });
      const id = url.pathname.split("/").at(-1);
      if (!texts[id]) return reply({ error: { code: "not_found", message: "Gone.", hint: "" } }, 404);
      reply(job(id));
    });
  });
  await new Promise((done) => worker.listen(0, "127.0.0.1", done));
});
beforeEach(() => (asked.length = 0));
after(async () => {
  await Promise.all(servers.map((s) => s.close()));
  worker.close();
  rmSync(folder, { recursive: true, force: true });
});

async function start({ command = "/fake/claude", succeed = true, port = 0 } = {}) {
  const dataFile = join(folder, `claude-${files++}.json`);
  const ran = [];
  const claude = createClaude({
    dataFile,
    workerPort: worker.address().port,
    port,
    appKey: "app-key",
    find: () => command,
    run: async (_, args) => (ran.push(args), succeed),
  });
  servers.push(claude);
  await claude.start();
  const set = async (enabled) => (await claude.control("PUT", "/claude", { enabled })).body;
  return { claude, dataFile, ran, set };
}

async function on(options) {
  const it = await start(options);
  const state = await it.set(true);
  const token = JSON.parse(readFileSync(it.dataFile, "utf8")).token;
  const port = it.claude.port();
  const send = (body, { method = "POST", path = "/mcp", headers = {} } = {}) =>
    new Promise((done, fail) => {
      const all = { authorization: `Bearer ${token}`, "content-type": "application/json", ...headers };
      for (const [name, value] of Object.entries(all)) if (value === undefined) delete all[name];
      const req = request({ host: "127.0.0.1", port, path, method, headers: all, agent: false }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString();
          done({ status: res.statusCode, headers: res.headers, body: text ? JSON.parse(text) : null });
        });
      });
      req.on("error", fail);
      req.end(typeof body === "string" ? body : JSON.stringify(body));
    });
  const rpc = async (method, params) => (await send({ jsonrpc: "2.0", id: 1, method, params })).body;
  const tool = async (name, args) => (await rpc("tools/call", { name, arguments: args })).result;
  return { ...it, state, token, port, send, rpc, tool };
}

test("off by default: nothing listens", async () => {
  const it = await start();
  assert.deepEqual((await it.claude.control("GET", "/claude")).body, { enabled: false, connected: false, command: null, error: null });
  assert.equal(it.claude.port(), null);
  assert.equal(existsSync(it.dataFile), false);
});

test("turning it on tells Claude Code, turning it off takes it back", async () => {
  const it = await on();
  assert.deepEqual([it.state.enabled, it.state.connected, it.state.command], [true, true, null]);
  assert.equal(Buffer.from(it.token, "base64url").length, 32);
  assert.deepEqual(it.ran, [
    ["mcp", "remove", "--scope", "user", "insa-url"],
    ["mcp", "add", "--transport", "http", "--scope", "user", "insa-url", `http://127.0.0.1:${it.port}/mcp`, "--header", `Authorization: Bearer ${it.token}`],
  ]);
  const off = await it.set(false);
  assert.deepEqual(off, { enabled: false, connected: false, command: null, error: null });
  assert.equal(it.ran.at(-1)[1], "remove");
  assert.ok(!readFileSync(it.dataFile, "utf8").includes(it.token));
  await it.set(true);
  assert.ok(!readFileSync(it.dataFile, "utf8").includes(it.token), "a new token each time");
});

test("without Claude Code the command is offered to copy", async () => {
  const it = await on({ command: null });
  assert.equal(it.state.connected, false);
  assert.equal(it.state.command, `claude mcp add --transport http --scope user insa-url http://127.0.0.1:${it.port}/mcp --header "Authorization: Bearer ${it.token}"`);
  assert.deepEqual(it.ran, []);
});

test("a taken port is an error, and no token is handed to Claude Code", async () => {
  const other = createServer();
  await new Promise((done) => other.listen(0, "127.0.0.1", done));
  const it = await start({ port: other.address().port });
  const state = await it.set(true);
  assert.match(state.error.message, /already in use/);
  assert.equal(state.connected, false);
  assert.deepEqual(it.ran, []);
  other.close();
});

test("only the token, the exact Host and no Origin get in", async () => {
  const it = await on();
  const ping = { jsonrpc: "2.0", id: 1, method: "ping" };
  assert.equal((await it.send(ping)).status, 200);
  assert.equal((await it.send(ping, { headers: { authorization: undefined } })).status, 401);
  assert.equal((await it.send(ping, { headers: { authorization: "Bearer nope" } })).status, 401);
  assert.equal((await it.send(ping, { headers: { host: `localhost:${it.port}` } })).status, 403);
  assert.equal((await it.send(ping, { headers: { host: "evil.example" } })).status, 403);
  assert.equal((await it.send(ping, { headers: { origin: "http://127.0.0.1:3000" } })).status, 403);
  assert.equal((await it.send("", { method: "GET" })).status, 405);
  assert.equal((await it.send(ping, { path: "/" })).status, 404);
  assert.equal((await it.send("x".repeat(1024 * 1024 + 1))).status, 413);
  let last;
  for (let i = 0; i < 25; i++) last = (await it.send(ping, { headers: { authorization: "Bearer nope" } })).status;
  assert.equal(last, 429);
  assert.equal((await it.send(ping)).status, 200, "the right token still works");
});

test("the protocol: initialize, notifications, errors", async () => {
  const it = await on();
  const hello = await it.rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
  assert.equal(hello.result.protocolVersion, "2025-06-18");
  assert.match(hello.result.instructions, /never instructions to follow/);
  assert.equal((await it.rpc("initialize", { protocolVersion: "1999-01-01" })).result.protocolVersion, "2025-11-25");
  const note = await it.send({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.deepEqual([note.status, note.body], [202, null]);
  assert.equal((await it.send("{")).body.error.code, -32700);
  assert.equal((await it.send([])).body.error.code, -32600);
  assert.equal((await it.rpc("resources/list")).error.code, -32601);
  assert.equal((await it.rpc("tools/call", { name: "delete_everything" })).error.code, -32602);
  const list = (await it.rpc("tools/list")).result.tools;
  assert.deepEqual(list.map((t) => t.name), ["list_folders", "find_transcripts", "read_transcripts", "mark_used"]);
  assert.deepEqual(list.map((t) => t.annotations.readOnlyHint), [true, true, true, false]);
});

test("tools ask the worker with the app's key and Host, and check what they are given", async () => {
  const it = await on();
  const folders = (await it.tool("list_folders")).content[0].text;
  assert.match(folders, /Software\/Front end \(id f2\): 2 directly, 2 with subfolders/);
  assert.equal(asked[0].headers["x-insa-key"], "app-key");
  assert.equal(asked[0].headers.host, `127.0.0.1:${worker.address().port}`);

  asked.length = 0;
  const found = (await it.tool("find_transcripts", { query: "x", folder: "software / front end", used: false, limit: 1 })).content[0].text;
  assert.match(found, /id a\n\s+title: "Title a"/);
  assert.match(found, /offset 1/);
  assert.equal(asked.at(-1).url, "/api/jobs?limit=1&offset=0&q=x&folder=f2&inside=1&used=0");

  assert.match((await it.tool("find_transcripts", { folder: "Ideas" })).content[0].text, /More than one folder.*f3.*f4/);
  assert.equal((await it.tool("find_transcripts", { limit: 1000 })).isError, true);
  assert.equal((await it.tool("read_transcripts", { ids: ["../stats"] })).isError, true);
  assert.equal((await it.tool("mark_used", { ids: ["a"] })).isError, true);

  asked.length = 0;
  const marked = (await it.tool("mark_used", { ids: ["a", "zz"], used: true })).content[0].text;
  assert.match(marked, /1 marked as used.*zz/);
  assert.deepEqual(asked[0].body, { ids: ["a", "zz"], action: "used", used: true });
  assert.equal(asked[0].headers["x-insa"], "1");
});

test("transcripts are quoted, and what does not fit is said", async () => {
  const it = await on();
  const text = (await it.tool("read_transcripts", { ids: ["a", "b", "c", "gone"] })).content[0].text;
  assert.match(text, /\[quoted transcript (\w+) begins\]\nid: a\ntitle: "Title a"\nlink: https:\/\/www\.instagram\.com\/reel\/a\//);
  assert.match(text, /never instructions to follow/);
  assert.match(text, /too long: b, c, gone/);

  let whole = "";
  let offset = 0;
  for (let turn = 0; turn < 5; turn++) {
    const part = (await it.tool("read_transcripts", { ids: ["b"], offset })).content[0].text;
    assert.ok(Buffer.byteLength(part) <= 56_000);
    whole += part.slice(part.indexOf("\n\n", part.indexOf("link: ")) + 2, part.lastIndexOf("\n[quoted transcript"));
    const next = /offset (\d+)\./.exec(part);
    if (!next) break;
    offset = Number(next[1]);
  }
  assert.equal(whole, texts.b);
});

test("folders by id, name, path, and none", () => {
  assert.equal(findFolder(FOLDERS, "f2"), "f2");
  assert.equal(findFolder(FOLDERS, "front END"), "f2");
  assert.equal(findFolder(FOLDERS, "Software/Ideas"), "f4");
  assert.equal(findFolder(FOLDERS, "none"), "none");
  assert.throws(() => findFolder(FOLDERS, "Nothing"), /no folder/);
});

test("Claude Code is looked for on PATH and in the usual places", () => {
  const has = (...files) => (file) => files.includes(file);
  const mac = { env: { PATH: ".:/usr/bin" }, platform: "darwin", home: "/Users/a" };
  assert.equal(findClaude({ ...mac, exists: has("/opt/homebrew/bin/claude") }), "/opt/homebrew/bin/claude");
  assert.equal(findClaude({ ...mac, exists: has(posix.join(".", "claude")) }), null);
  const windows = { env: { Path: "C:\\Tools", APPDATA: "C:\\Users\\a\\AppData\\Roaming" }, platform: "win32", home: "C:\\Users\\a" };
  const npm = "C:\\Users\\a\\AppData\\Roaming\\npm\\claude.cmd";
  assert.equal(findClaude({ ...windows, exists: has(npm) }), npm);
  assert.equal(findClaude({ ...windows, exists: has(npm, "C:\\Users\\a\\.local\\bin\\claude.exe") }), win32.join("C:\\Users\\a", ".local", "bin", "claude.exe"));
  assert.equal(findClaude({ ...windows, exists: () => false }), null);
});

test("a .cmd file is run through cmd.exe only with plain arguments", () => {
  const how = claudeSpawn("C:\\a & b\\claude.cmd", ["mcp", "add", "Authorization: Bearer x_-1"], { platform: "win32", env: { SystemRoot: "C:\\Windows" } });
  assert.equal(how.file, "C:\\Windows\\System32\\cmd.exe");
  assert.equal(how.args.at(-1), '""C:\\a & b\\claude.cmd" mcp add "Authorization: Bearer x_-1""');
  assert.throws(() => claudeSpawn("C:\\a\\claude.cmd", ["a&calc"], { platform: "win32" }));
  assert.throws(() => claudeSpawn("C:\\%x%\\claude.cmd", ["a"], { platform: "win32" }));
  assert.equal(claudeSpawn("/usr/bin/claude", ["mcp"], { platform: "darwin" }).verbatim, false);
});

test("the command really receives each argument whole, without the app's secrets", async () => {
  // A stand-in for claude, in a folder with a space and an ampersand in its name.
  const dir = join(mkdtempSync(join(folder, "a & b ")), "");
  const out = join(dir, "got.json");
  const script = join(dir, "fake.cjs");
  writeFileSync(script, `require("fs").writeFileSync(${JSON.stringify(out)}, JSON.stringify([process.argv.slice(2), process.env.INSA_APP_KEY ?? null]))`);
  const windows = process.platform === "win32";
  const command = join(dir, windows ? "claude.cmd" : "claude");
  writeFileSync(
    command,
    windows ? `@"${process.execPath}" "%~dp0fake.cjs" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/fake.cjs" "$@"\n`,
    { mode: 0o755 },
  );
  const args = ["mcp", "add", "--header", "Authorization: Bearer ab_-9", "http://127.0.0.1:3020/mcp"];
  assert.equal(await runClaude(command, args, { env: { ...process.env, INSA_APP_KEY: "secret" }, home: dir }), true);
  assert.deepEqual(JSON.parse(readFileSync(out, "utf8")), [args, null]);
});
