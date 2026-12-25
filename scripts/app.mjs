// The runner as the desktop app uses it (CONTRACT.md, "Desktop app"): no console, no
// browser. The shell is told how things stand in messages, and asks for a stop in one.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync } from "node:fs";
import { get } from "node:http";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { createControlServer } from "./gateway.mjs";
import { endTree, isWindows, killTree, ownGroup, socketPath, venvPython } from "./platform.mjs";
import { createUpdater } from "./update.mjs";

const START_TIMEOUT_MS = 180_000;
// How long the worker may take to finish after its input was closed.
const GRACE_MS = 6000;

function listening(host, number) {
  return new Promise((done) => {
    const socket = connect({ host, port: number });
    const finish = (answer) => {
      socket.destroy();
      done(answer);
    };
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    socket.setTimeout(1000, () => finish(false));
  });
}

/**
 * True when the port is taken. ::1 counts too: a browser opening localhost may try it
 * first, and would land on whatever else is there.
 */
export async function busy(number) {
  if ((await listening("127.0.0.1", number)) || (await listening("::1", number))) return true;
  return new Promise((done) => {
    const server = createServer();
    server.once("error", () => done(true));
    server.listen(number, "127.0.0.1", () => server.close(() => done(false)));
  });
}

/** The status of a GET, or 0 when nothing answered. */
export function status(url, headers = {}) {
  return new Promise((done) => {
    const request = get(url, { agent: false, timeout: 60_000, headers }, (response) => {
      response.resume();
      done(response.statusCode);
    });
    request.on("error", () => done(0));
    request.on("timeout", () => request.destroy());
  });
}

/**
 * Whether our own server answers there. The key is only sent to something that refuses
 * a request without it, so another program on the port is never handed it.
 */
export async function answers(url, key) {
  return (await status(url)) === 403 && (await status(url, { "X-Insa-Key": key })) === 200;
}

/** What to run. The tests give stand-ins instead. */
export function appParts(root, env, { webPort, workerPort }) {
  const web = join(root, "web");
  const worker = join(root, "worker");
  const next = join(web, "node_modules", "next", "dist", "bin", "next");
  const uvicorn = ["-m", "uvicorn", "app.main:app", "--host", "127.0.0.1"];
  uvicorn.push("--port", String(workerPort), "--timeout-graceful-shutdown", "2");
  return {
    check() {
      if (!existsSync(next) || !existsSync(join(web, ".next", "BUILD_ID"))) return "Part of insa-url is missing.";
      if (!existsSync(env.INSA_PYTHON || venvPython(worker))) return "The speech packages are not installed.";
      return null;
    },
    worker: { command: env.INSA_PYTHON || venvPython(worker), args: uvicorn, cwd: worker },
    web: { command: process.execPath, args: [next, "start", "-H", "127.0.0.1", "-p", String(webPort)], cwd: web },
    phone: { command: process.execPath, args: [join(root, "scripts", "gateway.mjs")], cwd: root },
    claude: { command: process.execPath, args: [join(root, "scripts", "claude.mjs")], cwd: root },
  };
}

/**
 * Starts everything and reports through `send`. `done` resolves with the exit code once
 * nothing is left running.
 */
export function startApp({
  root,
  env,
  send,
  parts,
  log = (line) => console.log(line),
  createUpdates = createUpdater,
  startTimeoutMs = START_TIMEOUT_MS,
  graceMs = GRACE_MS,
}) {
  const webPort = Number(env.INSA_APP_PORT);
  const workerPort = Number(env.INSA_WORKER_PORT);
  const key = env.INSA_APP_KEY;
  const children = {};
  let stopping = null;
  let ready = false;
  let updates = null;
  let reaper;
  let finish;
  const done = new Promise((resolve) => (finish = resolve));

  const running = (child) => child.pid && child.exitCode === null && child.signalCode === null;
  const exited = (child, ms) =>
    new Promise((resolve) => {
      if (!running(child)) return resolve();
      const timer = setTimeout(resolve, ms);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });

  /** Kills only the trees under the processes started here. */
  function kill(child) {
    if (child.pid && (running(child) || ownGroup())) killTree(child.pid);
  }

  function stop(code = 0) {
    stopping ??= (async () => {
      updates?.updater.close();
      updates?.server.close();
      updates?.server.closeAllConnections();
      const all = Object.values(children);
      // A closed input is how the worker and the gateway are asked to finish, which on
      // Windows is the only polite way there is.
      children.worker?.stdin?.end();
      children.phone?.stdin?.end();
      children.claude?.stdin?.end();
      if (children.worker) await exited(children.worker, graceMs);
      all.forEach((child) => child.pid && endTree(child.pid));
      await Promise.all(all.map((child) => exited(child, ownGroup() ? 1500 : 0)));
      all.forEach(kill);
      await Promise.all(all.map((child) => exited(child, 3000)));
      finish(code);
    })();
    return done;
  }

  function fail(message, reason) {
    if (stopping) return;
    send({ type: "failed", message, ...(reason && { reason }) });
    stop(1);
  }

  function start(name, spec, extra, { optional = false, input = false } = {}) {
    const child = spawn(spec.command, spec.args, {
      cwd: spec.cwd,
      env: { ...env, NEXT_TELEMETRY_DISABLED: "1", PYTHONUTF8: "1", PYTHONUNBUFFERED: "1", ...extra, ...spec.env },
      stdio: [input ? "pipe" : "ignore", "pipe", "pipe"],
      detached: ownGroup(),
      windowsHide: true,
    });
    children[name] = child;
    child.stdin?.on("error", () => {});
    if (child.pid) reaper?.stdin.write(`${child.pid}\n`);
    for (const stream of [child.stdout, child.stderr]) {
      createInterface({ input: stream }).on("line", (line) => log(`${name} | ${line}`));
    }
    const lost = async (why) => {
      if (stopping) return;
      if (optional) {
        const what = name === "claude" ? "Claude access" : "Phone access";
        return log(`The ${name} part stopped (${why}). ${what} is off until a restart.`);
      }
      log(`The ${name} part stopped (${why}).`);
      const port = name === "web" ? webPort : workerPort;
      // Someone else took the port between choosing and starting: other ports will do.
      if (!ready && (await busy(port))) return fail("Another program is using the port insa-url chose.", "port");
      fail(name === "web" ? "The part of insa-url that shows the page stopped." : "The part of insa-url that transcribes stopped.");
    };
    child.on("error", (error) => lost(error.message));
    child.on("exit", (code, signal) => setTimeout(() => lost(signal ?? `code ${code}`), 100));
    return child;
  }

  async function until(url, deadline) {
    while (!stopping && !(await answers(url, key))) {
      if (Date.now() > deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return !stopping;
  }

  async function begin() {
    if (!key || !webPort || !workerPort) return fail("insa-url was not started correctly.");
    const missing = parts.check?.();
    if (missing) return fail(missing);
    const [webTaken, workerTaken] = await Promise.all([busy(webPort), busy(workerPort)]);
    if (webTaken || workerTaken) return fail("Another program is using the port insa-url chose.", "port");
    if (stopping) return;

    // macOS and Linux do not end children with their parent.
    if (ownGroup()) {
      reaper = spawn(process.execPath, [join(root, "scripts", "platform.mjs"), "reap"], {
        detached: true,
        stdio: ["pipe", "ignore", "ignore"],
      });
      reaper.stdin.on("error", () => {});
      reaper.stdin.unref();
      reaper.unref();
    }

    // Phone access, Claude access and updates are asked for over pipes that only this
    // process, their own parts and the web server know the name and key of.
    const secret = () => randomBytes(24).toString("hex");
    const channel = { INSA_GATEWAY_PIPE: socketPath(`insa-${secret().slice(0, 24)}`), INSA_GATEWAY_KEY: secret() };
    const claudeChannel = { INSA_CLAUDE_PIPE: socketPath(`insa-${secret().slice(0, 24)}`), INSA_CLAUDE_KEY: secret() };
    const updateChannel = { INSA_UPDATE_PIPE: socketPath(`insa-${secret().slice(0, 24)}`), INSA_UPDATE_KEY: secret() };
    const updater = createUpdates({
      root,
      home: env.INSA_HOME || root,
      env,
      running: async () => {
        const response = await fetch(`http://127.0.0.1:${workerPort}/api/stats`, {
          headers: { "X-Insa-Key": key },
          signal: AbortSignal.timeout(5000),
        });
        return response.ok ? (await response.json()).running : null;
      },
      quit: () => {
        send({ type: "quit" });
        stop(0);
      },
    });
    const server = createControlServer(updater, updateChannel.INSA_UPDATE_KEY);
    server.on("error", (error) => log(`Updates are not available: ${error.message}`));
    server.listen(updateChannel.INSA_UPDATE_PIPE, () => {
      if (!isWindows()) chmodSync(updateChannel.INSA_UPDATE_PIPE, 0o600);
    });
    updates = { updater, server };

    const ports = { INSA_APP_PORT: String(webPort), INSA_WORKER_PORT: String(workerPort) };
    start("worker", parts.worker, { ...ports, INSA_PORT: String(workerPort), INSA_LIFELINE: "1" }, { input: true });
    start("web", parts.web, { ...ports, ...channel, ...claudeChannel, ...updateChannel });
    if (parts.phone) {
      start("phone", parts.phone, { ...channel, INSA_UPSTREAM_PORT: String(webPort) }, { optional: true, input: true });
    }
    if (parts.claude) {
      start("claude", parts.claude, { ...ports, ...claudeChannel }, { optional: true, input: true });
    }

    const deadline = Date.now() + startTimeoutMs;
    if (!(await until(`http://127.0.0.1:${webPort}/`, deadline))) return fail("insa-url did not start in time.");
    send({ type: "web" });
    if (!(await until(`http://127.0.0.1:${workerPort}/api/health`, deadline))) {
      return fail("insa-url did not start in time.");
    }
    ready = true;
    send({ type: "ready" });
    updater.start();
  }

  begin().catch((error) => {
    log(error.stack ?? String(error));
    fail("insa-url could not start.");
  });
  return { stop, done };
}
