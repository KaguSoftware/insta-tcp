// The gateway from the point of view of someone else on the same network. Everything
// listens on 127.0.0.1 only, through the address list the gateway lets tests supply.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, request } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import { allowedTarget, createControlServer, createGateway, listAddresses } from "./gateway.mjs";

const LOOPBACK = [{ address: "127.0.0.1", label: "Test" }];
const folder = mkdtempSync(join(tmpdir(), "insa-gateway-"));
const seen = []; // what reached the app
const openUpstream = new Set();
let upstream;
let files = 0;
const gateways = [];

before(async () => {
  upstream = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    const record = { method: req.method, url: req.url, headers: req.headers, body: "" };
    seen.push(record);
    if (req.url === "/api/events") {
      openUpstream.add(res);
      res.on("close", () => openUpstream.delete(res));
      res.writeHead(200, { "content-type": "text/event-stream" });
      return res.write("data: 1\n\n");
    }
    req.on("end", () => {
      record.body = Buffer.concat(chunks).toString();
      const cache = new URL(req.url, "http://upstream").searchParams.get("cache");
      res.writeHead(200, {
        ...(cache && { "cache-control": cache }),
        "content-type": "text/plain",
        "set-cookie": "from=app",
        "access-control-allow-origin": "*",
      });
      res.end("app says hello");
    });
  });
  await new Promise((done) => upstream.listen(0, "127.0.0.1", done));
});

after(async () => {
  await Promise.all(gateways.map((g) => g.close()));
  upstream.closeAllConnections();
  upstream.close();
  rmSync(folder, { recursive: true, force: true });
});

async function open(options = {}) {
  const dataFile = options.dataFile ?? join(folder, `devices-${files++}.json`);
  const gateway = createGateway({
    dataFile,
    upstreamPort: upstream.address().port,
    port: 0,
    addresses: () => LOOPBACK,
    identify: async () => "home",
    warn: async () => null,
    pollMs: 50,
    ...options,
  });
  gateways.push(gateway);
  await gateway.start();
  return { gateway, dataFile };
}

/** A gateway that is on, with helpers to talk to it as a phone would. */
async function on(options) {
  const { gateway, dataFile } = await open(options);
  const state = (await gateway.control("PUT", "/remote", { enabled: true })).body;
  assert.equal(state.error, null);
  const port = state.port;
  const origin = `http://127.0.0.1:${port}`;
  const send = (path, { method = "GET", headers = {}, body } = {}) =>
    new Promise((done, fail) => {
      const req = request({ host: "127.0.0.1", port, path, method, headers, agent: false }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => done({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
      });
      req.on("error", fail);
      req.end(body);
    });
  const newCode = async () => new URL((await gateway.control("POST", "/code")).body.url).hash.slice(1);
  const pair = (code, headers = {}) =>
    send("/pair", {
      method: "POST",
      headers: { origin, "x-insa": "1", "content-type": "application/json", ...headers },
      body: JSON.stringify({ code }),
    });
  const login = async (headers) => {
    const answer = await pair(await newCode(), headers);
    assert.equal(answer.status, 204);
    return answer.headers["set-cookie"][0].split(";")[0];
  };
  return { gateway, dataFile, port, origin, send, newCode, pair, login };
}

/** Bytes as written, for requests a well-behaved client would never send. */
function raw(port, text, wait = 3000) {
  return new Promise((done) => {
    let got = "";
    const started = Date.now();
    const socket = connect({ host: "127.0.0.1", port }, () => socket.write(text));
    const timer = setTimeout(() => socket.destroy(), wait);
    socket.on("data", (d) => (got += d));
    socket.on("error", () => {});
    socket.on("close", () => {
      clearTimeout(timer);
      done({ got, ms: Date.now() - started });
    });
  });
}

const listening = (port) =>
  new Promise((done) => {
    const socket = connect({ host: "127.0.0.1", port }, () => (socket.destroy(), done(true)));
    socket.on("error", () => done(false));
  });

/** Opens the event stream through the gateway; `ended` settles when it is cut. */
function stream(port, cookie) {
  return new Promise((ready) => {
    const req = request({ host: "127.0.0.1", port, path: "/api/events", headers: { cookie }, agent: false }, (res) => {
      const ended = new Promise((done) => res.on("close", done));
      res.on("error", () => {});
      res.once("data", (first) => ready({ first: String(first), ended }));
    });
    req.on("error", () => {});
    req.end();
  });
}

const within = (promise, ms) =>
  Promise.race([promise.then(() => true), new Promise((done) => setTimeout(done, ms, false))]);

test("off by default: nothing listens and no code can be made", async () => {
  const { gateway } = await open();
  const state = (await gateway.control("GET", "/remote")).body;
  assert.equal(state.enabled, false);
  assert.equal((await gateway.control("POST", "/code")).status, 409);
});

test("turning it off stops listening and cuts open connections", async () => {
  const phone = await on();
  const events = await stream(phone.port, await phone.login());
  assert.match(events.first, /data: 1/);
  await phone.gateway.control("PUT", "/remote", { enabled: false });
  assert.ok(await within(events.ended, 1000));
  assert.equal(await listening(phone.port), false);
});

describe("pairing", () => {
  test("the code is 128 bits, works once, and the cookie is locked down", async () => {
    const phone = await on();
    const code = await phone.newCode();
    assert.ok(Buffer.from(code, "base64url").length >= 16);
    const first = await phone.pair(code, { "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0)" });
    assert.equal(first.status, 204);
    const cookie = first.headers["set-cookie"][0];
    for (const flag of ["HttpOnly", "SameSite=Strict", "Max-Age=7776000", "Path=/"]) assert.ok(cookie.includes(flag), flag);
    assert.equal((await phone.pair(code)).status, 401, "reused");

    const token = cookie.split(";")[0].split("=")[1];
    assert.equal(Buffer.from(token, "base64url").length, 32);
    const saved = readFileSync(phone.dataFile, "utf8");
    assert.ok(!saved.includes(token) && !saved.includes(code), "only a hash is stored");
    assert.equal(JSON.parse(saved).devices[0].name, "iPhone");
  });

  test("an older code dies when a new one is made, and codes expire", async () => {
    let time = Date.now();
    const phone = await on({ now: () => time });
    const old = await phone.newCode();
    const fresh = await phone.newCode();
    assert.equal((await phone.pair(old)).status, 401);
    time += 5 * 60_000 + 1;
    assert.equal((await phone.pair(fresh)).status, 401);
  });

  test("guessing is rate limited, even for the right code", async () => {
    const phone = await on();
    const code = await phone.newCode();
    const statuses = [];
    for (let i = 0; i < 7; i++) statuses.push((await phone.pair(`guess${i}`)).status);
    assert.deepEqual(statuses, [401, 401, 401, 401, 401, 429, 429]);
    assert.equal((await phone.pair(code)).status, 429);
  });

  test("another site cannot post a code", async () => {
    const phone = await on();
    const code = await phone.newCode();
    assert.equal((await phone.pair(code, { origin: "http://evil.example" })).status, 403);
    assert.equal((await phone.pair(code, { "x-insa": "0" })).status, 403);
    const body = JSON.stringify({ code });
    const noOrigin = await phone.send("/pair", { method: "POST", headers: { "x-insa": "1" }, body });
    assert.equal(noOrigin.status, 403);
    assert.equal((await phone.pair(code)).status, 204, "the code survived");
  });

  test("oversized and unsized bodies are refused", async () => {
    const phone = await on();
    assert.equal((await phone.pair("x".repeat(5000))).status, 400);
    const chunked = await phone.send("/pair", {
      method: "POST",
      headers: { origin: phone.origin, "x-insa": "1", "transfer-encoding": "chunked" },
      body: "{}",
    });
    assert.equal(chunked.status, 400);
  });

  test("the page needs nothing from outside and clears the code from the address", async () => {
    const phone = await on();
    const page = await phone.send("/pair");
    assert.equal(page.status, 200);
    assert.match(page.headers["content-security-policy"], /default-src 'none'; script-src 'sha256-/);
    assert.match(page.body, /history\.replaceState/);
    // The name every SVG carries; browsers never fetch it.
    assert.doesNotMatch(page.body.replace("http://www.w3.org/2000/svg", ""), /https?:\/\//);
  });
});

describe("without a session", () => {
  test("only the pairing page or a bare 401, and nothing reaches the app", async () => {
    const phone = await on();
    const before = seen.length;
    for (const path of ["/", "/t/abc", "/api/jobs", "/api/health", "/_next/static/x.js", "/icon.svg", "/manifest.webmanifest", "/api/remote"]) {
      const answer = await phone.send(path);
      assert.equal(answer.status, 401, path);
      assert.doesNotMatch(answer.body, /version|insa-url|title"/i, path);
      assert.equal(answer.headers.server, undefined);
    }
    const page = await phone.send("/", { headers: { accept: "text/html" } });
    assert.match(page.body, /Pair this phone/);
    const write = await phone.send("/api/jobs", { method: "POST", headers: { origin: phone.origin, "x-insa": "1" }, body: "{}" });
    assert.equal(write.status, 401);
    assert.equal(seen.length, before);
  });

  test("made-up cookies are refused and rate limited", async () => {
    const phone = await on();
    const cookie = await phone.login();
    const statuses = new Set();
    for (let i = 0; i < 35; i++) statuses.add((await phone.send("/api/jobs", { headers: { cookie: `insa_phone=forged${i}` } })).status);
    assert.deepEqual([...statuses], [401, 429]);
    assert.equal((await phone.send("/api/jobs", { headers: { cookie } })).status, 200, "the real phone still works");
  });

  test("no 100 Continue invites a body", async () => {
    const phone = await on();
    const { got } = await raw(
      phone.port,
      `POST /api/jobs/upload HTTP/1.1\r\nHost: 127.0.0.1:${phone.port}\r\nOrigin: ${phone.origin}\r\nX-Insa: 1\r\nContent-Length: 2000000000\r\nExpect: 100-continue\r\n\r\n`,
    );
    assert.match(got, /^HTTP\/1\.1 401/);
  });

  test("a session ends after 90 days", async () => {
    let time = Date.now();
    const phone = await on({ now: () => time });
    const cookie = await phone.login();
    time += 91 * 86_400_000;
    assert.equal((await phone.send("/api/jobs", { headers: { cookie } })).status, 401);
  });
});

describe("attacks with a paired phone's address", () => {
  let phone;
  let cookie;
  before(async () => {
    phone = await on();
    cookie = await phone.login();
  });
  const head = (line, extra = "", host = `127.0.0.1:${phone.port}`) =>
    `${line}\r\nHost: ${host}\r\nCookie: ${cookie}\r\nConnection: close\r\n${extra}\r\n`;
  const status = async (text) => Number((await raw(phone.port, text)).got.slice(9, 12));

  test("DNS rebinding: any other Host is refused", async () => {
    for (const host of ["evil.example", `evil.example:${phone.port}`, "127.0.0.1", `localhost:${phone.port}`, "127.0.0.1:3000"]) {
      assert.equal(await status(head("GET /api/jobs HTTP/1.1", "", host)), 403, host);
    }
    assert.equal(await status(head("GET /api/jobs HTTP/1.1", "Host: evil.example\r\n")), 403, "two Hosts");
    assert.equal(await status(`GET /api/jobs HTTP/1.0\r\nCookie: ${cookie}\r\n\r\n`), 403, "no Host");
  });

  test("cross-origin reads and writes are refused", async () => {
    const before = seen.length;
    const origin = { cookie, origin: "http://evil.example" };
    assert.equal((await phone.send("/api/jobs", { headers: origin })).status, 403);
    assert.equal((await phone.send("/api/jobs", { method: "POST", headers: { cookie, "x-insa": "1" } })).status, 403);
    assert.equal((await phone.send("/api/jobs", { method: "POST", headers: { cookie, origin: phone.origin } })).status, 403);
    assert.equal((await phone.send("/api/jobs", { headers: { cookie, "sec-fetch-site": "cross-site" } })).status, 403);
    assert.equal(seen.length, before);
  });

  test("absolute-form and authority-form targets are refused", async () => {
    const before = seen.length;
    for (const target of ["http://127.0.0.1:8210/api/health", `http://127.0.0.1:${phone.port}/api/remote`, "//evil.example/x", "*"]) {
      assert.match(String(await status(head(`GET ${target} HTTP/1.1`))), /^40[03]$/, target);
    }
    assert.equal((await raw(phone.port, "CONNECT 127.0.0.1:3000 HTTP/1.1\r\nHost: x\r\n\r\n")).got, "");
    assert.equal(seen.length, before);
  });

  test("no spelling of /api/remote, Next's tooling or the image fetcher gets through", async () => {
    const before = seen.length;
    const paths = [
      "/api/remote", "/api/remote/code", "/api/remote/devices/abc", "/api/remote/", "/api/REMOTE", "/API/remote",
      "/api/%72emote", "/%61pi/remote", "/api%2Fremote", "/api/%2572emote", "/api/./remote", "/api/jobs/../remote",
      "/api/jobs/%2e%2e/remote", "/api/jobs%2f..%2fremote", "/api\\remote", "/api/%5cremote", "//api/remote",
      "/api//remote", "/api/remote.rsc", "/api/remote%00", "/api/remote%3f", "/_next/image?url=/api/remote&w=64&q=75",
      "/_next/mcp", "/_next/data/x/api/remote.json", "/__nextjs_launch-editor?file=x", "/%5f%5fnextjs_original-stack-frames",
    ];
    for (const path of paths) assert.equal(await status(head(`GET ${path} HTTP/1.1`)), 403, path);
    assert.equal(seen.length, before);
    assert.ok(allowedTarget("/api/jobs?q=%2F..%2Fremote"), "a query is just a query");
    assert.ok(allowedTarget("/_next/static/chunks/app/t/%5Bid%5D/page.js"));
    assert.ok(allowedTarget("/api/remotely"));
  });

  test("a phone cannot reach updating, however it is spelled", async () => {
    const before = seen.length;
    const paths = [
      "/api/update", "/api/update/install", "/api/update/check", "/api/UPDATE", "/API/Update/Install",
      "/api/%75pdate", "/api/jobs/../update", "/api//update", "/api/update/",
    ];
    for (const path of paths) assert.equal(await status(head(`GET ${path} HTTP/1.1`)), 403, path);
    assert.equal(seen.length, before);
    assert.equal(allowedTarget("/api/update?x=1"), false);
    assert.ok(allowedTarget("/api/updates"));
  });

  test("the app sees its own Host and Origin, no cookie and no smuggled headers", async () => {
    const answer = await phone.send("/api/jobs", {
      method: "POST",
      headers: {
        cookie,
        origin: phone.origin,
        "x-insa": "1",
        "x-forwarded-for": "127.0.0.1",
        "x-forwarded-host": "evil.example",
        forwarded: "for=127.0.0.1",
        "x-middleware-subrequest": "proxy",
        "next-action": "abc",
        authorization: "Bearer x",
        "x-insa-via": "pc",
        "x-insa-key": "guess",
        connection: "x-insa-via",
      },
      body: "{}",
    });
    assert.equal(answer.status, 200);
    const sent = seen.at(-1);
    const local = `127.0.0.1:${upstream.address().port}`;
    assert.equal(sent.headers.host, local);
    assert.equal(sent.headers.origin, `http://${local}`);
    assert.equal(sent.headers["x-insa-via"], "phone");
    for (const name of ["cookie", "x-forwarded-for", "x-forwarded-host", "forwarded", "x-middleware-subrequest", "next-action", "authorization", "x-insa-key"]) {
      assert.equal(sent.headers[name], undefined, name);
    }
    assert.equal(sent.body, "{}");
    assert.equal(answer.headers["set-cookie"], undefined);
    assert.equal(answer.headers["access-control-allow-origin"], undefined);
  });

  test("request smuggling: ambiguous or unframed bodies never reach the app", async () => {
    const before = seen.length;
    const inner = "GET /api/remote HTTP/1.1\r\nHost: x\r\n\r\n";
    assert.equal(await status(head("GET /api/jobs HTTP/1.1", `Content-Length: ${inner.length}\r\n`) + inner), 400);
    assert.equal(await status(head("GET /api/jobs HTTP/1.1", "Transfer-Encoding: chunked\r\n") + "0\r\n\r\n"), 400);
    const write = `Origin: ${phone.origin}\r\nX-Insa: 1\r\n`;
    for (const framing of [
      "Content-Length: 4\r\nTransfer-Encoding: chunked\r\n",
      "Content-Length: 4\r\nContent-Length: 5\r\n",
      "Transfer-Encoding: chunked, identity\r\n",
    ]) {
      assert.equal(await status(head("POST /api/jobs HTTP/1.1", write + framing) + "0\r\n\r\n"), 400, framing);
    }
    assert.equal(seen.slice(before).some((r) => r.url === "/api/remote"), false);

    // A DELETE whose body holds a second request stays one request with a body.
    const count = seen.length;
    const chunk = `${inner.length.toString(16)}\r\n${inner}\r\n0\r\n\r\n`;
    assert.equal(await status(head("DELETE /api/jobs/abc HTTP/1.1", `${write}Transfer-Encoding: chunked\r\n`) + chunk), 200);
    assert.equal(seen.length, count + 1);
    assert.equal(seen.at(-1).body, inner);
  });

  test("HTTP upgrade is dropped", async () => {
    const before = seen.length;
    const { got } = await raw(phone.port, head("GET /_next/webpack-hmr HTTP/1.1", "Upgrade: websocket\r\nConnection: Upgrade\r\n"));
    assert.equal(got, "");
    assert.equal(seen.length, before);
  });

  test("huge headers are refused", async () => {
    const answer = await status(head("GET /api/jobs HTTP/1.1", `X-Big: ${"a".repeat(64_000)}\r\n`));
    assert.equal(answer, 431);
  });

  test("one address cannot hold more than 32 connections", async () => {
    const other = await on();
    const sockets = [];
    let dropped = 0;
    for (let i = 0; i < 40; i++) {
      const socket = connect({ host: "127.0.0.1", port: other.port });
      socket.on("error", () => {}).on("close", () => (dropped += 1));
      sockets.push(socket);
    }
    await new Promise((done) => setTimeout(done, 500));
    assert.equal(dropped, 8);
    sockets.forEach((s) => s.destroy());
  });

  test("slow headers and slow bodies are cut off", async () => {
    const [headers, body] = await Promise.all([
      raw(phone.port, "GET / HTTP/1.1\r\nHost: ", 25_000),
      raw(
        phone.port,
        `POST /pair HTTP/1.1\r\nHost: 127.0.0.1:${phone.port}\r\nOrigin: ${phone.origin}\r\nX-Insa: 1\r\nContent-Length: 100\r\n\r\n{`,
        25_000,
      ),
    ]);
    assert.ok(headers.ms < 14_000, `headers held for ${headers.ms} ms`);
    assert.ok(body.ms < 7_000, `body held for ${body.ms} ms`);
  });
});

describe("devices", () => {
  test("removing one cuts it off at once and leaves the others", async () => {
    const phone = await on();
    const first = await phone.login();
    const second = await phone.login();
    const [a, b] = await Promise.all([stream(phone.port, first), stream(phone.port, second)]);
    const devices = (await phone.gateway.control("GET", "/remote")).body.devices;
    assert.equal(devices.length, 2);
    assert.equal(devices[0].tokenHash, undefined);
    assert.equal((await phone.gateway.control("DELETE", `/devices/${devices[0].id}`)).body.devices.length, 1);
    assert.ok(await within(a.ended, 1000), "removed stream ends");
    assert.equal(await within(b.ended, 200), false, "the other stays");
    assert.equal((await phone.send("/api/jobs", { headers: { cookie: first } })).status, 401);
    assert.equal((await phone.send("/api/jobs", { headers: { cookie: second } })).status, 200);
    assert.equal((await phone.gateway.control("DELETE", "/devices/nope")).status, 404);
  });

  test("the choice and the pairing survive a restart", async () => {
    const phone = await on();
    const cookie = await phone.login();
    await phone.gateway.close();
    const { gateway } = await open({ dataFile: phone.dataFile });
    const state = (await gateway.control("GET", "/remote")).body;
    assert.equal(state.enabled, true);
    const answer = await fetch(`http://127.0.0.1:${state.port}/api/jobs`, { headers: { cookie } });
    assert.equal(answer.status, 200);
  });
});

test("an address that disappears is reported and picked up again", async () => {
  let available = LOOPBACK;
  const phone = await on({ addresses: () => available });
  available = [];
  await new Promise((done) => setTimeout(done, 300));
  let state = (await phone.gateway.control("GET", "/remote")).body;
  assert.equal(state.enabled, true);
  assert.equal(state.error.code, "network");
  assert.equal(await listening(phone.port), false);
  available = [{ address: "127.0.0.2", label: "Other network" }];
  await new Promise((done) => setTimeout(done, 300));
  assert.equal((await phone.gateway.control("GET", "/remote")).body.address, "127.0.0.1", "no network is joined unasked");
  available = LOOPBACK;
  await new Promise((done) => setTimeout(done, 300));
  state = (await phone.gateway.control("GET", "/remote")).body;
  assert.equal(state.error, null);
  assert.equal(await listening(state.port), true);
});

test("another network with the same address is not joined", async () => {
  let network = "aa:aa:aa:aa:aa:01 192.168.1.0/255.255.255.0";
  const home = network;
  const phone = await on({ identify: async () => network, recheckMs: 0 });
  const cookie = await phone.login();
  const events = await stream(phone.port, cookie);
  network = "bb:bb:bb:bb:bb:02 192.168.1.0/255.255.255.0"; // the café
  assert.ok(await within(events.ended, 1000), "open connections are cut");
  let state = (await phone.gateway.control("GET", "/remote")).body;
  assert.equal(state.enabled, true);
  assert.equal(state.error.message, "Phone access is paused because this is a different network.");
  assert.equal(await listening(phone.port), false);
  assert.equal((await phone.gateway.control("POST", "/code")).status, 409);
  network = home;
  await new Promise((done) => setTimeout(done, 300));
  state = (await phone.gateway.control("GET", "/remote")).body;
  assert.equal(state.error, null, "back home it carries on");

  network = "bb:bb:bb:bb:bb:02 192.168.1.0/255.255.255.0";
  state = (await phone.gateway.control("PUT", "/remote", { enabled: true })).body;
  assert.equal(state.error, null, "turned on again there, on purpose");
  assert.equal(await listening(state.port), true);
});

test("a restart somewhere else, or nowhere identifiable, does not listen", async () => {
  const phone = await on();
  await phone.gateway.close();
  for (const [identify, expected] of [
    [async () => "somewhere else", /different network/],
    [async () => null, /could not be identified/],
    [async () => Promise.reject(new Error("no arp")), /could not be identified/],
  ]) {
    const { gateway } = await open({ dataFile: phone.dataFile, identify });
    const state = (await gateway.control("GET", "/remote")).body;
    assert.match(state.error.message, expected);
    await assert.rejects(phone.send("/pair"));
    await gateway.close();
  }
});

test("turning it on where the network is unknown does not listen", async () => {
  const { gateway } = await open({ identify: async () => null });
  const state = (await gateway.control("PUT", "/remote", { enabled: true })).body;
  assert.match(state.error.message, /could not be identified/);
  assert.equal((await gateway.control("POST", "/code")).status, 409);
});

test("one unreadable look is forgiven, two are not", async () => {
  const answers = ["home", "home", null, "home"];
  let last = "home";
  const phone = await on({ identify: async () => (answers.length ? answers.shift() : last), recheckMs: 0 });
  await new Promise((done) => setTimeout(done, 400));
  assert.equal(await listening(phone.port), true);
  last = null;
  await new Promise((done) => setTimeout(done, 400));
  assert.equal(await listening(phone.port), false);
});

test("an old look at the network answers nothing", async () => {
  const phone = await on({ pollMs: 60_000, staleMs: 200 });
  assert.equal((await phone.send("/pair")).status, 200);
  await new Promise((done) => setTimeout(done, 300));
  await assert.rejects(phone.send("/pair"), "dropped while the network is looked at again");
  await new Promise((done) => setTimeout(done, 100));
  assert.equal((await phone.send("/pair")).status, 200);
});

test("a warning is looked up in the background and cached with the network", async () => {
  const warning = { code: "network", message: "This looks like a shared network.", hint: "Use Tailscale." };
  let answer;
  let calls = 0;
  const { gateway } = await open({ warn: () => (calls++, new Promise((done) => (answer = done))), warningMs: 60_000 });
  const first = (await gateway.control("PUT", "/remote", { enabled: true })).body;
  assert.deepEqual([first.warning, first.checking], [null, true], "the answer does not wait");
  assert.equal(first.error, null);
  answer(warning);
  await new Promise((done) => setTimeout(done, 20));
  for (let i = 0; i < 3; i++) {
    const state = (await gateway.control("GET", "/remote")).body;
    assert.deepEqual([state.warning, state.checking], [warning, false]);
  }
  await new Promise((done) => setTimeout(done, 200)); // several polls of the network
  assert.equal(calls, 1, "not looked up again while nothing changed");
  const off = (await gateway.control("PUT", "/remote", { enabled: false })).body;
  assert.deepEqual([off.warning, off.checking], [null, false]);
});

test("an old warning is refreshed when asked, keeping the old one meanwhile", async () => {
  let answer = { code: "network", message: "a", hint: "b" };
  const { gateway } = await open({ warn: async () => answer, warningMs: 0 });
  await gateway.control("PUT", "/remote", { enabled: true });
  await new Promise((done) => setTimeout(done, 20));
  answer = null; // the user has fixed it
  const state = (await gateway.control("GET", "/remote")).body;
  assert.deepEqual([state.warning.message, state.checking], ["a", false]);
  await new Promise((done) => setTimeout(done, 20));
  assert.equal((await gateway.control("GET", "/remote")).body.warning, null);
});

test("only listed addresses can be chosen", async () => {
  const phone = await on();
  for (const address of ["0.0.0.0", "8.8.8.8", "::"]) {
    assert.equal((await phone.gateway.control("PUT", "/remote", { enabled: true, address })).status, 400);
  }
  assert.equal((await phone.gateway.control("PUT", "/remote", { enabled: "yes" })).status, 400);
});

test("the control channel needs the key", async () => {
  const { gateway } = await open();
  const control = createControlServer(gateway, "right");
  await new Promise((done) => control.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${control.address().port}/remote`;
  assert.equal((await fetch(url)).status, 403);
  assert.equal((await fetch(url, { headers: { "x-insa-key": "wrong" } })).status, 403);
  assert.equal((await fetch(url, { headers: { "x-insa-key": "right" } })).status, 200);
  control.closeAllConnections();
  control.close();
});

test("only private and Tailscale addresses are listed, without virtual adapters", () => {
  const v4 = (address, mac = "90:e8:68:00:00:01") => [{ address, family: "IPv4", internal: false, mac }];
  const found = listAddresses({
    "Loopback Pseudo-Interface 1": [{ address: "127.0.0.1", family: "IPv4", internal: true }],
    Tailscale: v4("100.101.102.103", "00:00:00:00:00:00"),
    "Ethernet": v4("192.168.1.5"),
    "Wi-Fi": v4("10.0.0.20"),
    "vEthernet (Default Switch)": v4("172.30.32.1", "00:15:5d:01:17:00"),
    "vEthernet (WSL (Hyper-V firewall))": v4("172.20.0.1", "00:15:5d:aa:00:00"),
    "vEthernet (External Switch)": v4("192.168.1.9"),
    "VirtualBox Host-Only Network": v4("192.168.56.1", "0a:00:27:00:00:05"),
    "Ethernet 2": v4("192.168.56.1", "0a:00:27:00:00:06"),
    docker0: v4("172.17.0.1", "02:42:ac:11:00:01"),
    "Mobile": v4("100.70.0.1"), // carrier-grade NAT, not Tailscale
    "Public": v4("203.0.113.7"),
    "Link local": v4("169.254.10.10"),
    "Outside 172": v4("172.32.0.1"),
  }, "win32");
  assert.deepEqual(found.map((a) => a.address), ["10.0.0.20", "192.168.1.5", "192.168.1.9", "100.101.102.103"]);
  assert.equal(found[0].label, "Wi-Fi");
});

test("a disk that refuses a save never crashes it, and nothing removed comes back", async () => {
  const { gateway, dataFile, login, pair, newCode, send } = await on();
  const cookie = await login();
  const devices = () => JSON.parse(readFileSync(dataFile, "utf8")).devices.length;
  mkdirSync(`${dataFile}.tmp`); // a folder in the way makes every write fail

  assert.equal((await pair(await newCode())).status, 500);
  const [device] = (await gateway.control("GET", "/remote")).body.devices;
  const after = (await gateway.control("DELETE", `/devices/${device.id}`)).body;
  assert.deepEqual(after.devices, []);
  assert.equal(after.error.code, "internal");
  assert.notEqual((await send("/api/jobs", { headers: { cookie } })).status, 200);
  assert.equal(devices(), 1);

  rmSync(`${dataFile}.tmp`, { recursive: true });
  for (let i = 0; i < 40 && devices(); i++) await new Promise((done) => setTimeout(done, 50));
  assert.equal(devices(), 0);
  assert.equal((await gateway.control("GET", "/remote")).body.error, null);
});

/** A paired phone that only needs to ask. */
async function paired(options) {
  const phone = await on(options);
  const cookie = await phone.login();
  return (path, headers = {}) => phone.send(path, { headers: { cookie, ...headers } });
}

test("the app's key is added for the web server, and a phone's own never is", async () => {
  const get = await paired({ appKey: "desktop-key" });
  seen.length = 0;
  await get("/api/jobs", { "x-insa-key": "forged" });
  assert.equal(seen[0].headers["x-insa-key"], "desktop-key");
});

test("without a desktop app there is no key to add", async () => {
  const get = await paired({ appKey: "" });
  seen.length = 0;
  await get("/api/jobs", { "x-insa-key": "forged" });
  assert.equal(seen[0].headers["x-insa-key"], undefined);
});

test("a phone is never told it may keep an answer without asking", async () => {
  const get = await paired();
  for (const [given, passed] of [
    ["private, max-age=31536000, immutable", "private, no-cache"],
    ["private, no-cache", "private, no-cache"],
    ["no-store", "no-store"],
  ]) {
    const answer = await get(`/api/jobs/a/thumbnail?cache=${encodeURIComponent(given)}`);
    assert.equal(answer.headers["cache-control"], passed, given);
  }
});
