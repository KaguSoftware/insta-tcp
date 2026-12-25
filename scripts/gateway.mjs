// The phone gateway (CONTRACT.md, "Phone access"): the only part of the app that
// listens on the network. It is off until the user turns it on, and it answers
// nothing but the pairing page until a phone holds a session cookie. The one other
// thing is /share, for an iPhone's Share menu, with a token that can only add links.
//
// The app controls it over a named pipe (a Unix socket elsewhere) whose name and key
// run.mjs makes up at every start. A web page cannot open a pipe, and nothing on the
// network is told the name or the key.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { networkInterfaces } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describeAddress, isWindows, networkIdentity, networkWarning } from "./platform.mjs";

const PORT = 3010;
const COOKIE = "insa_phone";
const CODE_LIFE = 5 * 60_000;
const SESSION_DAYS = 90;
const SESSION_LIFE = SESSION_DAYS * 86_400_000;
const MAX_DEVICES = 20;
const MAX_SOCKETS = 128;
const MAX_SOCKETS_PER_PEER = 32;
const PAIR_FAILURES = 5; // per minute, per peer
const COOKIE_FAILURES = 30;
const SHARE_LIMIT = 4096; // bytes of a shared link and what comes with it
const SHARES = 30; // links a minute, per phone
// How often the network is looked at again while nothing about the interfaces changed,
// and how old that look may be before a request is no longer answered on its strength.
const RECHECK_MS = 10_000;
const STALE_MS = 30_000;
// A warning older than this is looked at again when the app asks, never on a timer.
const WARNING_MS = 15_000;

// Only these are passed on. Anything a phone, or someone posing as one, adds beyond
// them (cookies, X-Forwarded-*, Next's internal x- headers) stops here.
const REQUEST_HEADERS = [
  "accept",
  "accept-language",
  "cache-control",
  "content-type",
  "if-modified-since",
  "if-none-match",
  "if-range",
  "last-event-id",
  "next-router-prefetch",
  "next-router-segment-prefetch",
  "next-router-state-tree",
  "next-url",
  "range",
  "rsc",
  "sec-fetch-dest",
  "sec-fetch-mode",
  "sec-fetch-site",
  "user-agent",
  "x-insa",
];
const DROPPED_RESPONSE_HEADERS = /^(connection|keep-alive|transfer-encoding|upgrade|trailer|set-cookie|proxy-.*|access-control-.*)$/;

const hash = (value) => createHash("sha256").update(value).digest("hex");

function same(a, b) {
  return a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

// ---------------------------------------------------------------- addresses

/** The IPv4 addresses a phone could reach, in the order to offer them. */
export function listAddresses(interfaces = networkInterfaces(), platform = process.platform) {
  const found = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const { address, family, internal, mac } of entries ?? []) {
      if (internal || family !== "IPv4") continue;
      const what = describeAddress(name, address, mac, platform);
      if (what) found.push({ address, ...what });
    }
  }
  return found.sort((x, y) => x.rank - y.rank).map(({ address, label }) => ({ address, label }));
}

// ---------------------------------------------------------------- paths

/**
 * Whether a request target may be passed to the app. Only plain paths: no absolute
 * form, nothing that could be read differently further down, and nothing under /api
 * unless it is written literally and is not phone management, updating, Claude access
 * or sharing, which the gateway answers itself.
 */
export function allowedTarget(target) {
  if (!target.startsWith("/") || target.length > 4096) return false;
  const raw = target.split("?", 1)[0];
  let path;
  try {
    path = decodeURIComponent(raw);
  } catch {
    return false;
  }
  // A percent sign left after decoding means it was encoded twice.
  if (/[%\\#]|\/\/|[\x00-\x1f\x7f]/.test(path)) return false;
  if (path.split("/").some((part) => part === "." || part === "..")) return false;
  const lower = path.toLowerCase();
  if (lower === "/api" || lower.startsWith("/api/")) {
    return path === raw && /^\/api(\/[A-Za-z0-9_-]+)+$/.test(raw) && !/^\/api\/(remote|update|claude|phone)(\/|$)/i.test(raw);
  }
  // Next's own tooling (the dev server has routes that open files) and its image
  // fetcher, which requests local URLs by itself, are not for phones.
  if (lower.startsWith("/__")) return false;
  if (lower.startsWith("/_next") && !lower.startsWith("/_next/static/")) return false;
  return true;
}

// ---------------------------------------------------------------- shared links

const LINK_HOSTS = new Set(
  ["instagram.com", "youtube.com", "youtube-nocookie.com", "youtu.be"].flatMap((host) => [host, `www.${host}`, `m.${host}`]).concat("music.youtube.com"),
);

/** Every piece of text a shortcut may have sent: plain, JSON or a form. */
function texts(type, body) {
  if (/json/i.test(type)) {
    try {
      const found = [];
      const walk = (value, depth) => {
        if (typeof value === "string") found.push(value);
        else if (value && typeof value === "object" && depth < 5) Object.values(value).forEach((v) => walk(v, depth + 1));
      };
      walk(JSON.parse(body), 0);
      return found;
    } catch {}
  }
  if (/x-www-form-urlencoded/i.test(type)) return [...new URLSearchParams(body).values(), body];
  return [body];
}

/** The first Instagram or YouTube link in what was shared, or null. */
export function sharedLink(type, body) {
  for (const text of texts(type, body)) {
    for (const [found] of text.matchAll(/https?:\/\/[^\s"'<>\\]+/gi)) {
      const link = found.replace(/[.,;:!?)\]}]+$/, "");
      try {
        if (LINK_HOSTS.has(new URL(link).hostname)) return link;
      } catch {}
    }
  }
  return null;
}

/** An answer a shortcut can show as it stands. */
function say(res, status, sentence) {
  answer(res, status, { "Content-Type": "text/plain; charset=utf-8" }, sentence);
}

// ---------------------------------------------------------------- pairing page

const PAIR_STYLE = `
:root{color-scheme:dark}
body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:24px;box-sizing:border-box;
background:#121211;color:#cfcdc4;font:18px/1.6 system-ui,sans-serif;text-align:center}
main{max-width:22rem}
svg{width:72px;height:72px}
h1{font-size:22px;font-weight:600;margin:20px 0 8px}
p{color:#98968e;margin:0}
`;

const PAIR_SCRIPT = `
(async()=>{
const title=document.querySelector("h1"),text=document.querySelector("p");
const say=(a,b)=>{title.textContent=a;text.textContent=b};
const code=location.hash.slice(1);
history.replaceState(null,"",location.pathname);
if(!code)return say("Pair this phone","Open insa-url on your computer, choose Use on your phone, and scan the code.");
say("Pairing","One moment.");
try{
const answer=await fetch("/pair",{method:"POST",headers:{"content-type":"application/json","x-insa":"1"},body:JSON.stringify({code})});
if(answer.ok)return location.replace("/");
if(answer.status===429)return say("Too many tries","Wait a minute, then scan a new code.");
say("That code no longer works","Codes work once and last five minutes. Make a new one in insa-url on your computer.");
}catch{say("Your computer did not answer","Check that insa-url is open and both are on the same network, then scan again.")}
})();
`;

const PAIR_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#121211">
<title>Pair this phone</title><link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Cpath fill='%238f8d86' d='M14 60C6 60 4 52 4 41C4 30 4.5 19 6 10C7 3 13 2 17 6L27 16C30 15.3 34 15.3 37 16L47 6C51 2 57 3 58 10C59.5 19 60 30 60 41C60 52 58 60 50 60Z'/%3E%3C/svg%3E">
<style>${PAIR_STYLE}</style></head>
<body><main>
<svg viewBox="0 0 64 64" aria-hidden="true"><path fill="#cfcdc4" d="M14 53C6 53 4 46 4 37C4 28 4.5 19 6 10C7 3 13 2 17 6L27 15C30 14.3 34 14.3 37 15L47 6C51 2 57 3 58 10C59.5 19 60 28 60 37C60 46 58 53 50 53H31C27.5 58 22.5 61.5 16.5 62.4C14.6 62.7 13.9 60.8 15.1 59.6C17 57.7 18 55.6 18.2 53Z"/><ellipse fill="#121211" cx="21" cy="33" rx="4.8" ry="7.2"/><ellipse fill="#121211" cx="43" cy="33" rx="4.8" ry="7.2"/></svg>
<h1>Pair this phone</h1>
<p>This page needs JavaScript.</p>
</main><script>${PAIR_SCRIPT}</script></body></html>
`;

const sha256 = (text) => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;
const PAIR_CSP = `default-src 'none'; script-src ${sha256(PAIR_SCRIPT)}; style-src ${sha256(PAIR_STYLE)}; img-src data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

const BASE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
};

/** An answer of the gateway's own. The connection closes, so unread bodies go with it. */
function answer(res, status, headers = {}, body = "") {
  res.writeHead(status, { ...BASE_HEADERS, ...headers, "Content-Length": Buffer.byteLength(body), Connection: "close" });
  res.end(body);
}

function refuse(res, status, code, message, hint) {
  const body = JSON.stringify({ error: { code, message, hint } });
  answer(res, status, { "Content-Type": "application/json" }, body);
}

const forbidden = (res, status = 403) =>
  refuse(res, status, "forbidden", "This request was blocked.", "Pair this phone again from your computer.");

/** A plain word for the device; the User-Agent itself is never stored or shown. */
function deviceName(agent = "") {
  if (/iPhone/.test(agent)) return "iPhone";
  if (/iPad/.test(agent)) return "iPad";
  if (/Android/.test(agent)) return /Mobile/.test(agent) ? "Android phone" : "Android tablet";
  if (/Macintosh/.test(agent)) return "Mac";
  if (/Windows/.test(agent)) return "Windows PC";
  return "Phone";
}

// ---------------------------------------------------------------- the gateway

export function createGateway({
  dataFile,
  upstreamPort = 3000,
  port = PORT,
  addresses = listAddresses, // tests pass loopback addresses
  identify = networkIdentity, // which network an address is on
  warn = networkWarning, // why a phone may not get through there
  warningMs = WARNING_MS,
  recheckMs = RECHECK_MS,
  staleMs = STALE_MS,
  pollMs = 3000,
  now = Date.now,
  appKey = process.env.INSA_APP_KEY ?? "", // the desktop app's, which the web server asks for
}) {
  const state = load();
  let server = null;
  let bound = null; // { address, port } while listening
  let error = null;
  let code = null; // { hash, expires }
  let closed = false;
  let unsaved = false; // what is on disk is behind what is true here
  let checked = { key: "", at: 0, network: null };
  let notice = { key: "", at: 0, value: null, pending: false, checking: false };
  let looking = false; // a fresh look asked for by a request is on its way
  let queue = Promise.resolve();
  const sockets = new Set();
  const deviceSockets = new Map(); // device id -> sockets that have used it
  const failures = new Map(); // "kind peer" -> { count, until }

  function load() {
    try {
      const saved = JSON.parse(readFileSync(dataFile, "utf8"));
      return {
        enabled: saved.enabled === true,
        address: typeof saved.address === "string" ? saved.address : null,
        network: typeof saved.network === "string" ? saved.network : null,
        devices: Array.isArray(saved.devices) ? saved.devices.filter((d) => d?.id && d.tokenHash) : [],
      };
    } catch {
      return { enabled: false, address: null, network: null, devices: [] };
    }
  }

  /** False if the disk refused, for example while a virus scanner holds the file. The timer tries again. */
  function save() {
    try {
      mkdirSync(dirname(dataFile), { recursive: true });
      writeFileSync(`${dataFile}.tmp`, JSON.stringify(state, null, 2), { mode: 0o600 });
      renameSync(`${dataFile}.tmp`, dataFile);
      unsaved = false;
    } catch {
      unsaved = true;
    }
    return !unsaved;
  }

  // ---- rate limiting

  function limited(kind, peer, limit) {
    const entry = failures.get(`${kind} ${peer}`);
    return !!entry && entry.until > now() && entry.count >= limit;
  }

  function failed(kind, peer) {
    if (failures.size > 1000) failures.clear();
    const key = `${kind} ${peer}`;
    const entry = failures.get(key);
    if (entry && entry.until > now()) entry.count += 1;
    else failures.set(key, { count: 1, until: now() + 60_000 });
  }

  // ---- sessions

  function cookieToken(req) {
    const match = /(?:^|;\s*)insa_phone=([A-Za-z0-9_-]{1,100})(?:;|$)/.exec(req.headers.cookie ?? "");
    return match?.[1] ?? null;
  }

  function session(token) {
    if (!token) return null;
    const digest = hash(token);
    const device = state.devices.find((d) => same(d.tokenHash, digest));
    if (!device || now() - Date.parse(device.pairedAt) > SESSION_LIFE) return null;
    return device;
  }

  function seen(device, socket) {
    const last = Date.parse(device.lastSeenAt);
    if (now() - last > 60_000) {
      device.lastSeenAt = new Date(now()).toISOString();
      save();
    }
    let set = deviceSockets.get(device.id);
    if (!set) deviceSockets.set(device.id, (set = new Set()));
    set.add(socket);
  }

  function forget(id) {
    state.devices = state.devices.filter((d) => d.id !== id);
    deviceSockets.get(id)?.forEach((socket) => socket.destroy());
    deviceSockets.delete(id);
  }

  // ---- requests from the network

  function handle(req, res) {
    req.on("error", () => {});
    res.on("error", () => {});
    const peer = req.socket.remoteAddress ?? "";
    if (!bound) return req.socket.destroy();
    // After sleep the computer may be somewhere else before the timer has noticed.
    if (Date.now() - checked.at > staleMs) {
      if (!looking) {
        looking = true;
        serialise(() => apply(true)).finally(() => (looking = false));
      }
      return req.socket.destroy();
    }
    const here = `${bound.address}:${bound.port}`;

    // Exactly one Host, naming the address itself: a rebound DNS name is not it.
    const hosts = req.rawHeaders.filter((_, i) => i % 2 === 0 && req.rawHeaders[i].toLowerCase() === "host");
    if (hosts.length !== 1 || req.headers.host !== here) return forbidden(res);
    if (!req.url.startsWith("/")) return forbidden(res, 400);

    // Before the checks below: a shortcut has no cookie, Origin or X-Insa, only its token.
    if (req.method === "POST" && req.url.split("?", 1)[0] === "/share") return share(req, res, peer);

    const read = req.method === "GET" || req.method === "HEAD";
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== `http://${here}`) return forbidden(res);
    if (!read && (origin === undefined || req.headers["x-insa"] !== "1")) return forbidden(res);
    const navigation = read && req.headers["sec-fetch-mode"] === "navigate";
    if (req.headers["sec-fetch-site"] === "cross-site" && !navigation) return forbidden(res);

    const path = req.url.split("?", 1)[0];
    if (path === "/pair") {
      if (req.method === "POST") return pair(req, res, peer);
      if (read) return page(res, 200);
      return forbidden(res, 405);
    }

    const token = cookieToken(req);
    const device = session(token);
    if (!device) {
      if (token) {
        if (limited("cookie", peer, COOKIE_FAILURES)) return forbidden(res, 429);
        failed("cookie", peer);
      }
      if (read && /text\/html/.test(req.headers.accept ?? "")) return page(res, 401);
      return forbidden(res, 401);
    }
    if (path === "/api/phone/share") {
      seen(device, req.socket);
      return shareSetting(req, res, device, `http://${here}/share`);
    }
    if (!allowedTarget(req.url)) return forbidden(res);
    seen(device, req.socket);
    forward(req, res, read);
  }

  function page(res, status) {
    answer(res, status, { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": PAIR_CSP }, PAIR_PAGE);
  }

  function pair(req, res, peer) {
    if (limited("pair", peer, PAIR_FAILURES)) return forbidden(res, 429);
    const declared = Number(req.headers["content-length"]);
    if (!(declared > 0 && declared <= 256)) {
      failed("pair", peer);
      return forbidden(res, 400);
    }
    const deadline = setTimeout(() => req.socket.destroy(), 5000);
    res.on("close", () => clearTimeout(deadline));
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      let given;
      try {
        given = JSON.parse(Buffer.concat(chunks).toString()).code;
      } catch {}
      // Checked again: many requests can be in flight from one peer.
      if (limited("pair", peer, PAIR_FAILURES)) return forbidden(res, 429);
      if (typeof given !== "string" || !code || code.expires <= now() || !same(code.hash, hash(given))) {
        failed("pair", peer);
        return forbidden(res, 401);
      }
      code = null;
      const token = randomBytes(32).toString("base64url");
      // The same phone pairing again keeps its shortcut working.
      const old = session(cookieToken(req));
      if (old) forget(old.id);
      const time = new Date(now()).toISOString();
      state.devices.push({
        id: randomBytes(16).toString("hex"),
        name: deviceName(req.headers["user-agent"]),
        tokenHash: hash(token),
        pairedAt: time,
        lastSeenAt: time,
        ...(old?.shareHash && { shareHash: old.shareHash }),
      });
      while (state.devices.length > MAX_DEVICES) forget(state.devices[0].id);
      if (!save()) {
        // A phone that would be forgotten at the next start is not paired.
        forget(state.devices.at(-1).id);
        return answer(res, 500);
      }
      answer(res, 204, {
        "Set-Cookie": `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}`,
      });
    });
  }

  /** The asking phone's own token for its Share menu. */
  function shareSetting(req, res, device, url) {
    const json = (body) => answer(res, 200, { "Content-Type": "application/json" }, JSON.stringify(body));
    if (req.method === "GET") return json({ enabled: Boolean(device.shareHash), url });
    if (req.method !== "POST" && req.method !== "DELETE") return forbidden(res, 405);
    const before = device.shareHash;
    const token = req.method === "POST" ? randomBytes(32).toString("base64url") : null;
    if (token) device.shareHash = hash(token);
    else delete device.shareHash;
    // A new token that would be forgotten at the next start is not handed out. A
    // removal stands either way, and the timer writes it.
    if (!save() && token) {
      device.shareHash = before;
      return refuse(res, 500, "internal", "The token could not be saved.", "Try again in a moment.");
    }
    return json(token ? { url, token } : { enabled: false, url });
  }

  /** A link from an iPhone's Share menu. Its token opens this and nothing else. */
  function share(req, res, peer) {
    const token = /^Bearer ([A-Za-z0-9_-]{1,100})$/.exec(req.headers.authorization ?? "")?.[1];
    const digest = token && hash(token);
    const device = digest && state.devices.find((d) => typeof d.shareHash === "string" && same(d.shareHash, digest));
    if (!device) {
      if (limited("share", peer, COOKIE_FAILURES)) return say(res, 429, "Too many tries. Wait a minute.");
      failed("share", peer);
      return say(res, 401, "This shortcut's token no longer works. Open Send from Instagram on your phone and make a new one.");
    }
    if (limited("adding", device.id, SHARES)) return say(res, 429, "That was a lot of links at once. Wait a minute.");
    failed("adding", device.id); // counts every use, not only failures
    const tooBig = () => say(res, 413, "That was too much to read. Share only the link.");
    if (Number(req.headers["content-length"]) > SHARE_LIMIT) return tooBig();
    if (req.headers.expect) res.writeContinue();
    const deadline = setTimeout(() => req.socket.destroy(), 5000);
    res.on("close", () => clearTimeout(deadline));
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size <= SHARE_LIMIT) return chunks.push(chunk);
      chunks.length = 0;
      if (!res.headersSent) tooBig();
    });
    req.on("end", () => {
      clearTimeout(deadline);
      if (res.headersSent) return;
      // Removed, or switched off, while the body was on its way.
      if (!state.devices.includes(device) || device.shareHash !== digest) return say(res, 401, "This phone is no longer paired.");
      const link = sharedLink(req.headers["content-type"] ?? "", Buffer.concat(chunks).toString());
      if (!link) return say(res, 400, "No Instagram or YouTube link was found in what was shared.");
      seen(device, req.socket);
      add(link, res);
    });
  }

  /** The same request the page makes to add a link. */
  function add(link, res) {
    const body = JSON.stringify({ urls: [link] });
    const local = `127.0.0.1:${upstreamPort}`;
    const headers = { host: local, "content-type": "application/json", "content-length": Buffer.byteLength(body), "x-insa": "1", "x-insa-via": "phone" };
    if (appKey) headers["x-insa-key"] = appKey;
    const silent = () => {
      if (!res.headersSent) say(res, 503, "insa-url on your computer did not answer. Check that it is still open.");
    };
    const upstream = httpRequest({ host: "127.0.0.1", port: upstreamPort, method: "POST", path: "/api/jobs", headers, agent: false, timeout: 20_000 });
    upstream.on("response", (incoming) => {
      const chunks = [];
      incoming.on("data", (chunk) => chunks.push(chunk));
      incoming.on("error", silent);
      incoming.on("end", () => {
        try {
          const result = JSON.parse(Buffer.concat(chunks).toString());
          if (result.created?.length) return say(res, 201, "Added to insa-url. Your computer is transcribing it.");
          if (result.existing?.length) return say(res, 200, "That one is already in your library.");
          const why = result.rejected?.[0]?.error ?? result.error;
          if (why?.message) return say(res, result.rejected?.length ? 400 : 502, `${why.message} ${why.hint ?? ""}`.trim());
        } catch {}
        silent();
      });
    });
    upstream.on("timeout", () => upstream.destroy());
    upstream.on("error", silent);
    res.on("close", () => upstream.destroy());
    upstream.end(body);
  }

  function forward(req, res, read) {
    const length = req.headers["content-length"];
    const chunked = req.headers["transfer-encoding"] !== undefined;
    // A body on a read would reach the app unframed and could pass for a second request.
    if (read && (chunked || Number(length) > 0)) return forbidden(res, 400);

    const local = `127.0.0.1:${upstreamPort}`;
    const headers = { host: local };
    for (const name of REQUEST_HEADERS) {
      if (req.headers[name] !== undefined) headers[name] = req.headers[name];
    }
    if (req.headers.origin !== undefined) headers.origin = `http://${local}`;
    headers["x-insa-via"] = "phone";
    // A phone's own value was never copied over; this one is ours to give.
    if (appKey) headers["x-insa-key"] = appKey;
    if (!read) {
      if (chunked) headers["transfer-encoding"] = "chunked";
      else headers["content-length"] = length ?? "0";
    }

    // Uploads and long waits for their answer; the event stream pings every 15 s.
    req.socket.setTimeout(10 * 60_000);
    const upstream = httpRequest({ host: "127.0.0.1", port: upstreamPort, method: req.method, path: req.url, headers, agent: false });
    upstream.on("response", (incoming) => {
      const out = { "x-content-type-options": "nosniff" };
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (!DROPPED_RESPONSE_HEADERS.test(name)) out[name] = value;
      }
      // A phone must keep nothing it may use without asking: it can be unpaired.
      if (/\bimmutable\b/i.test(out["cache-control"] ?? "")) out["cache-control"] = "private, no-cache";
      res.writeHead(incoming.statusCode, out);
      res.flushHeaders();
      incoming.on("error", () => res.destroy());
      incoming.pipe(res);
    });
    upstream.on("error", () => {
      if (res.headersSent) return res.destroy();
      refuse(res, 503, "internal", "insa-url on your computer did not answer.", "Check that it is still open.");
    });
    res.on("close", () => upstream.destroy());
    if (read) upstream.end();
    else {
      if (req.headers.expect) res.writeContinue();
      req.pipe(upstream);
    }
  }

  // ---- listening

  function listen(address) {
    const next = createServer({
      headersTimeout: 10_000,
      requestTimeout: 0, // a 2 GB upload over Wi-Fi takes a while; idle sockets still time out
      keepAliveTimeout: 5_000,
      connectionsCheckingInterval: 1_000,
      maxHeaderSize: 16 * 1024,
    });
    next.maxHeadersCount = 100;
    next.maxConnections = MAX_SOCKETS;
    next.timeout = 15_000;
    next.on("request", handle);
    // Without this Node says "100 Continue" before anyone has looked at the cookie.
    next.on("checkContinue", handle);
    next.on("upgrade", (_, socket) => socket.destroy());
    next.on("connect", (_, socket) => socket.destroy());
    next.on("connection", (socket) => {
      const peer = socket.remoteAddress;
      let count = 0;
      for (const other of sockets) if (other.remoteAddress === peer) count += 1;
      if (count >= MAX_SOCKETS_PER_PEER) return socket.destroy();
      sockets.add(socket);
      socket.on("error", () => {});
      socket.on("close", () => {
        sockets.delete(socket);
        deviceSockets.forEach((set) => set.delete(socket));
      });
    });
    return new Promise((done, fail) => {
      next.once("error", fail);
      next.listen({ host: address, port, exclusive: true }, () => {
        next.off("error", fail);
        next.on("error", () => {});
        server = next;
        bound = { address, port: next.address().port };
        done();
      });
    });
  }

  async function unlisten() {
    if (!server) return;
    const old = server;
    server = null;
    bound = null;
    const stopped = new Promise((done) => old.close(done));
    sockets.forEach((socket) => socket.destroy());
    await stopped;
  }

  /** The network the chosen address is on, looked up afresh only now and then. */
  async function lookAt(address, fresh) {
    // Cheap to read, and it changes whenever the computer joins or leaves a network.
    const key = JSON.stringify([address, addresses()]);
    if (fresh || key !== checked.key || Date.now() - checked.at >= recheckMs) {
      let network = await identify(address).catch(() => null);
      // One unreadable answer while already listening is a hiccup, two are not.
      if (!network && bound?.address === address && key === checked.key && !checked.missed) {
        checked = { ...checked, at: Date.now(), missed: true };
      } else checked = { key, at: Date.now(), network };
    }
    return checked.network;
  }

  /**
   * Starts looking for reasons a phone would fail, without anyone waiting for it: it
   * takes seconds on Windows. `checking` is true until a network's first answer.
   */
  function lookForTrouble(maxAge) {
    const key = JSON.stringify([state.address, checked.network]);
    const known = notice.key === key;
    if (known && (notice.pending || Date.now() - notice.at < maxAge)) return;
    notice = { key, at: Date.now(), value: known ? notice.value : null, pending: true, checking: !known };
    const mine = notice;
    Promise.resolve()
      .then(() => warn(state.address))
      .catch(() => null)
      .then((value) => {
        if (notice === mine) notice = { ...mine, at: Date.now(), value, pending: false, checking: false };
      });
  }

  /** Makes what is listening match what the user chose. */
  async function apply(fresh = false) {
    if (closed || !state.enabled) {
      error = null;
      code = null;
      return unlisten();
    }
    const available = addresses();
    if (!state.address && available.length) {
      state.address = available[0].address;
      save();
    }
    // Only ever the chosen address: a new network is not joined without being asked.
    if (!available.some((a) => a.address === state.address)) {
      await unlisten();
      error = state.address
        ? { code: "network", message: "This computer no longer has that address.", hint: "Reconnect to that network, or pick another address." }
        : { code: "network", message: "This computer is not on a home network.", hint: "Connect to Wi-Fi or Tailscale." };
      return;
    }
    // And only on the network it was turned on for.
    const network = await lookAt(state.address, fresh);
    if (!network || network !== state.network) {
      await unlisten();
      code = null;
      error = network
        ? { code: "network", message: "Phone access is paused because this is a different network.", hint: "Turn it on again to use it here." }
        : { code: "network", message: "Phone access is paused because this network could not be identified.", hint: "Check the connection, then turn it on again." };
      return;
    }
    lookForTrouble(Infinity); // only when the address or the network is new
    if (bound?.address === state.address) return void (error = null);
    await unlisten();
    try {
      await listen(state.address);
      error = null;
    } catch (cause) {
      error =
        cause.code === "EADDRINUSE"
          ? { code: "internal", message: `Port ${port} is already in use.`, hint: "Close the program that uses it." }
          : { code: "network", message: "That address could not be used.", hint: "Pick another address." };
    }
  }

  /** One change at a time, so two quick clicks cannot leave two listeners. */
  function serialise(work) {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  }

  const timer = setInterval(() => {
    if (unsaved) save();
    serialise(() => apply());
  }, pollMs);

  // ---- control, only ever reached from this computer

  const view = () => ({
    enabled: state.enabled,
    address: state.address,
    addresses: addresses(),
    port: bound?.port ?? port,
    warning: bound && !error ? notice.value : null,
    checking: Boolean(bound) && !error && notice.checking,
    devices: state.devices.map(({ id, name, pairedAt, lastSeenAt }) => ({ id, name, pairedAt, lastSeenAt })),
    error:
      error ??
      (unsaved
        ? { code: "internal", message: "This change is not saved yet.", hint: "Keep the app open. It tries again every few seconds." }
        : null),
  });

  const problem = (status, code_, message, hint) => ({ status, body: { error: { code: code_, message, hint } } });

  function control(method, path, body) {
    return serialise(async () => {
      if (method === "GET" && path === "/remote") {
        await apply();
        if (bound) lookForTrouble(warningMs);
        return { status: 200, body: view() };
      }
      if (method === "PUT" && path === "/remote") {
        const { enabled, address } = body ?? {};
        const valid =
          typeof enabled === "boolean" &&
          (address === undefined || addresses().some((a) => a.address === address));
        if (!valid) return problem(400, "bad_request", "The request was not valid.", "Reload the page.");
        state.enabled = enabled;
        // Switching phone access off takes the Share menu tokens with it.
        if (!enabled) state.devices.forEach((device) => delete device.shareHash);
        if (address !== undefined && address !== state.address) {
          state.address = address;
          code = null;
        }
        // Turning it on is the consent to listen on the network the computer is on now.
        const target = state.address ?? addresses()[0]?.address;
        if (enabled && target) {
          state.address = target;
          state.network = await lookAt(target, true);
        }
        save();
        await apply();
        // The user may just have changed something in the system's settings.
        if (bound) lookForTrouble(0);
        return { status: 200, body: view() };
      }
      if (method === "POST" && path === "/code") {
        await apply();
        if (!bound) return problem(409, "not_ready", "Phone access is not on.", "Turn it on first.");
        const fresh = randomBytes(16).toString("base64url");
        code = { hash: hash(fresh), expires: now() + CODE_LIFE };
        const url = `http://${bound.address}:${bound.port}/pair#${fresh}`;
        return { status: 200, body: { url, expiresAt: new Date(code.expires).toISOString() } };
      }
      const device = /^\/devices\/([A-Za-z0-9_-]+)$/.exec(path);
      if (method === "DELETE" && device) {
        if (!state.devices.some((d) => d.id === device[1])) {
          return problem(404, "not_found", "That device is not paired.", "Reload the page.");
        }
        forget(device[1]);
        save();
        return { status: 200, body: view() };
      }
      return problem(404, "not_found", "There is nothing here.", "Reload the page.");
    });
  }

  return {
    control,
    start: () => serialise(() => apply()),
    close() {
      closed = true;
      clearInterval(timer);
      return serialise(unlisten);
    },
  };
}

/** The control channel: HTTP over a pipe, every request carrying the key. */
export function createControlServer(gateway, key) {
  return createServer((req, res) => {
    const given = String(req.headers["x-insa-key"] ?? "");
    if (!same(hash(given), hash(key))) return res.writeHead(403).end();
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 4096) req.destroy();
      else chunks.push(chunk);
    });
    req.on("end", async () => {
      let result;
      try {
        const body = size ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
        result = await gateway.control(req.method, req.url, body);
      } catch {
        result = { status: 400, body: { error: { code: "bad_request", message: "The request was not valid.", hint: "Reload the page." } } };
      }
      res.writeHead(result.status, { "Content-Type": "application/json" }).end(JSON.stringify(result.body));
    });
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { INSA_GATEWAY_PIPE: pipe, INSA_GATEWAY_KEY: key, INSA_HOME, INSA_UPSTREAM_PORT } = process.env;
  if (!pipe || !key) {
    console.error("The gateway is started by run.mjs.");
    process.exit(1);
  }
  const home = INSA_HOME || join(dirname(fileURLToPath(import.meta.url)), "..");
  const gateway = createGateway({
    dataFile: join(home, "data", "devices.json"),
    upstreamPort: Number(INSA_UPSTREAM_PORT) || 3000,
  });
  createControlServer(gateway, key).listen(pipe, () => {
    if (!isWindows()) chmodSync(pipe, 0o600);
    gateway.start();
  });
  // run.mjs holds the other end of stdin: when it goes, however it goes, so does this.
  process.stdin.on("end", () => process.exit(0)).on("error", () => process.exit(0)).resume();
}
