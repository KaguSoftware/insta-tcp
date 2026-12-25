// Sharing from an iPhone: the one address of the gateway that needs no cookie.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { allowedTarget, createGateway, sharedLink } from "./gateway.mjs";

const folder = mkdtempSync(join(tmpdir(), "insa-share-"));
const gateways = [];
const seen = [];
let answer;
let upstream;
let files = 0;

before(async () => {
  upstream = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() });
      res.writeHead(201, { "content-type": "application/json" }).end(JSON.stringify(answer));
    });
  });
  await new Promise((done) => upstream.listen(0, "127.0.0.1", done));
});
beforeEach(() => {
  seen.length = 0;
  answer = { created: [{ id: "a" }], existing: [], rejected: [] };
});
after(async () => {
  await Promise.all(gateways.map((g) => g.close()));
  upstream.close();
  rmSync(folder, { recursive: true, force: true });
});

async function phone(dataFile = join(folder, `devices-${files++}.json`)) {
  const gateway = createGateway({
    dataFile,
    upstreamPort: upstream.address().port,
    port: 0,
    addresses: () => [{ address: "127.0.0.1", label: "Test" }],
    identify: async () => "home",
    warn: async () => null,
    appKey: "app-key",
  });
  gateways.push(gateway);
  await gateway.start();
  const { port } = (await gateway.control("PUT", "/remote", { enabled: true })).body;
  const origin = `http://127.0.0.1:${port}`;
  const send = (path, { method = "GET", headers = {}, body } = {}) =>
    new Promise((done, fail) => {
      const req = request({ host: "127.0.0.1", port, path, method, headers, agent: false }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => done({ status: res.statusCode, type: res.headers["content-type"], body: Buffer.concat(chunks).toString() }));
      });
      req.on("error", fail);
      req.end(body);
    });
  const pair = async (cookie) => {
    const code = new URL((await gateway.control("POST", "/code")).body.url).hash.slice(1);
    return new Promise((done) => {
      const headers = { origin, "x-insa": "1", ...(cookie && { cookie }), "content-length": JSON.stringify({ code }).length };
      const req = request({ host: "127.0.0.1", port, path: "/pair", method: "POST", headers, agent: false }, (res) => {
        res.resume();
        done(res.headers["set-cookie"][0].split(";")[0]);
      });
      req.end(JSON.stringify({ code }));
    });
  };
  const cookie = await pair();
  const own = (method, extra = {}) => send("/api/phone/share", { method, headers: { cookie, ...(method !== "GET" && { origin, "x-insa": "1" }), ...extra } });
  const token = async () => JSON.parse((await own("POST")).body).token;
  const share = (given, body, type = "text/plain") =>
    send("/share", { method: "POST", headers: { authorization: `Bearer ${given}`, "content-type": type }, body });
  return { gateway, dataFile, send, pair, cookie, own, token, share, origin };
}

const LINK = "https://www.instagram.com/reel/C8abc/?igsh=1";

test("a paired phone gets a token, stored only as a hash", async () => {
  const it = await phone();
  assert.deepEqual(JSON.parse((await it.own("GET")).body), { enabled: false, url: `${it.origin}/share` });
  const made = JSON.parse((await it.own("POST")).body);
  assert.equal(made.url, `${it.origin}/share`);
  assert.equal(Buffer.from(made.token, "base64url").length, 32);
  assert.ok(!readFileSync(it.dataFile, "utf8").includes(made.token));
  assert.equal(JSON.parse((await it.own("GET")).body).enabled, true);
  assert.equal(seen.length, 0, "nothing of this reaches the app");
});

test("the settings need the cookie, and changes need the same site", async () => {
  const it = await phone();
  assert.equal((await it.send("/api/phone/share")).status, 401);
  assert.equal((await it.send("/api/phone/share", { method: "POST", headers: { cookie: it.cookie } })).status, 403);
  assert.equal((await it.own("POST", { origin: "http://evil.example" })).status, 403);
  assert.equal(allowedTarget("/api/phone/share"), false);
  assert.equal(allowedTarget("/api/claude"), false);
  assert.equal(allowedTarget("/api/Claude"), false);
});

test("a link is added with the app's own request, and nothing else of the sender's", async () => {
  const it = await phone();
  const token = await it.token();
  const added = await it.share(token, JSON.stringify({ url: LINK }), "application/json");
  assert.equal(added.status, 201);
  assert.match(added.type, /^text\/plain/);
  assert.equal(seen[0].method, "POST");
  assert.equal(seen[0].url, "/api/jobs");
  assert.deepEqual(JSON.parse(seen[0].body), { urls: [LINK] });
  assert.equal(seen[0].headers["x-insa"], "1");
  assert.equal(seen[0].headers["x-insa-key"], "app-key");
  assert.equal(seen[0].headers.authorization, undefined);

  answer = { created: [], existing: [{ id: "a" }], rejected: [] };
  assert.equal((await it.share(token, `Look: ${LINK}.`)).status, 200);
  answer = { created: [], existing: [], rejected: [{ url: LINK, error: { message: "Not that one.", hint: "Try another." } }] };
  const no = await it.share(token, LINK);
  assert.deepEqual([no.status, no.body], [400, "Not that one. Try another."]);
});

test("the token opens nothing else, and a wrong one is rate limited", async () => {
  const it = await phone();
  const token = await it.token();
  assert.equal((await it.send("/api/jobs", { headers: { authorization: `Bearer ${token}` } })).status, 401);
  assert.equal((await it.send("/share", { headers: { authorization: `Bearer ${token}` } })).status, 401, "GET /share is the page");
  assert.equal((await it.send("/share", { method: "POST", headers: { cookie: it.cookie, origin: it.origin, "x-insa": "1" }, body: LINK })).status, 401);
  const statuses = [];
  for (let i = 0; i < 32; i++) statuses.push((await it.share(`wrong${i}`, LINK)).status);
  assert.ok(statuses.slice(0, 29).every((s) => s === 401));
  assert.equal(statuses.at(-1), 429);
  assert.equal((await it.share(token, LINK)).status, 201, "the right one still works");
  assert.equal(seen.length, 1);
});

test("too much, or no link, is refused before the app hears of it", async () => {
  const it = await phone();
  const token = await it.token();
  assert.equal((await it.share(token, "x".repeat(4097))).status, 413);
  assert.equal((await it.share(token, "no link here https://example.org/a")).status, 400);
  assert.equal(seen.length, 0);
});

test("the token goes with a new one, a removal, the device and phone access", async () => {
  const it = await phone();
  const first = await it.token();
  const second = await it.token();
  assert.equal((await it.share(first, LINK)).status, 401);
  assert.equal((await it.share(second, LINK)).status, 201);
  // Pairing the same phone again keeps the shortcut working.
  await it.pair(it.cookie);
  assert.equal((await it.share(second, LINK)).status, 201);
  const [device] = (await it.gateway.control("GET", "/remote")).body.devices;
  await it.gateway.control("DELETE", `/devices/${device.id}`);
  assert.equal((await it.share(second, LINK)).status, 401);

  const other = await phone();
  const token = await other.token();
  await other.gateway.control("PUT", "/remote", { enabled: false });
  assert.ok(!readFileSync(other.dataFile, "utf8").includes("shareHash"));
  assert.ok(token);
});

test("an old devices file, without any token, keeps working", async () => {
  const dataFile = join(folder, "old.json");
  const time = new Date().toISOString();
  writeFileSync(dataFile, JSON.stringify({ enabled: false, devices: [{ id: "1", name: "iPhone", tokenHash: "x", pairedAt: time, lastSeenAt: time }] }));
  const it = await phone(dataFile);
  assert.equal((await it.gateway.control("GET", "/remote")).body.devices.length, 2);
  assert.equal((await it.share("anything", LINK)).status, 401);
});

test("the first Instagram or YouTube link is found in whatever a shortcut sends", () => {
  assert.equal(sharedLink("text/plain", `Watch this ${LINK} https://youtu.be/x`), LINK);
  assert.equal(sharedLink("application/json", `{"a":{"b":"https:\\/\\/youtu.be\\/dQw4w9WgXcQ"}}`), "https://youtu.be/dQw4w9WgXcQ");
  assert.equal(sharedLink("application/x-www-form-urlencoded", `url=${encodeURIComponent(LINK)}`), LINK);
  assert.equal(sharedLink("text/plain", "https://instagram.com.example.org/reel/a"), null);
});
