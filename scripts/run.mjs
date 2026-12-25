// Installs, builds, checks and runs both halves of the app. No dependencies.
//   node scripts/run.mjs <dev|start|launch|desktop|install|build|check> [--open]
// `app` is the mode the desktop app uses; it starts it itself.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, readdirSync, readFileSync, statSync, watch } from "node:fs";
import { get } from "node:http";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import {
  endTree,
  isWindows,
  keepTitleArgs,
  killTree as killGroup,
  needsShell,
  openCommand,
  ownGroup,
  portOwner,
  socketPath,
  stopSignals,
  venvPython,
  windowTitle,
} from "./platform.mjs";
import { appParts, busy, startApp } from "./app.mjs";
import { createControlServer } from "./gateway.mjs";
import { createUpdater } from "./update.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const web = join(root, "web");
const worker = join(root, "worker");
const next = join(web, "node_modules", "next", "dist", "bin", "next");
const desktop = join(root, "desktop");
const electron = join(desktop, "node_modules", "electron");

// The packaged app brings its own Python with the worker's packages installed, and a
// web folder that is already built. Then nothing is installed, synced or built here,
// and neither pnpm nor uv is needed.
const bundledPython = process.env.INSA_PYTHON;

const env = { ...process.env, NEXT_TELEMETRY_DISABLED: "1", PYTHONUTF8: "1", PYTHONUNBUFFERED: "1" };

class Failure extends Error {}

/** Runs one step in the foreground and stops everything if it fails. */
function step(title, command, args, cwd) {
  console.log(`\n> ${title}`);
  // Arguments that go through a shell are fixed words.
  const result = needsShell(command)
    ? spawnSync([command, ...args].join(" "), { cwd, env, stdio: "inherit", shell: true })
    : spawnSync(command, args, { cwd, env, stdio: "inherit" });
  if (result.status !== 0) throw new Failure(`${title} failed.`);
}

function pnpm(title, args, cwd) {
  const direct = spawnSync("pnpm --version", { shell: true, stdio: "ignore" }).status === 0;
  step(title, direct ? "pnpm" : "corepack", direct ? args : ["pnpm", ...args], cwd);
}

function installDesktop() {
  pnpm("Installing the desktop app", ["install", "--frozen-lockfile"], desktop);
  // Electron fetches its program in a step of its own, checked against the package's checksums.
  if (!existsSync(join(electron, "path.txt"))) step("Fetching Electron", process.execPath, ["install.js"], electron);
}

const install = () => {
  pnpm("Installing the web app", ["install", "--frozen-lockfile"], web);
  step("Installing the worker", "uv", ["sync", "--frozen"], worker);
  installDesktop();
};

const build = () => step("Building the web app", process.execPath, [next, "build"], web);

function check() {
  pnpm("Lint (web)", ["run", "lint"], web);
  pnpm("Types (web)", ["run", "typecheck"], web);
  step("Lint (worker)", "uv", ["run", "ruff", "check"], worker);
  step("Format (worker)", "uv", ["run", "ruff", "format", "--check"], worker);
  step("Tests (worker)", "uv", ["run", "pytest", "-q"], worker);
  pnpm("Tests (web)", ["run", "test"], web);
  const tests = readdirSync(join(root, "scripts")).filter((name) => name.endsWith(".test.mjs"));
  step("Tests (scripts)", process.execPath, ["--test", ...tests], join(root, "scripts"));
  const shell = readdirSync(join(desktop, "test")).filter((name) => name.endsWith(".test.mjs"));
  step("Tests (desktop)", process.execPath, ["--test", ...shell], join(desktop, "test"));
  console.log("\nEverything passed.");
}

/** Newest modification time of a file, or of anything inside a folder. */
function newest(path) {
  if (!existsSync(path)) return 0;
  const info = statSync(path);
  if (!info.isDirectory()) return info.mtimeMs;
  return Math.max(info.mtimeMs, ...readdirSync(path).map((name) => newest(join(path, name))));
}

/** What the start script needs: install and build only when something changed. */
function prepare() {
  if (bundledPython) return;
  const installed = join(web, "node_modules", ".modules.yaml");
  if (!existsSync(next) || newest(join(web, "pnpm-lock.yaml")) > newest(installed)) {
    pnpm("Installing the web app", ["install", "--frozen-lockfile"], web);
  }
  const built = newest(join(web, ".next", "BUILD_ID"));
  const sources = ["src", "public", "next.config.ts", "package.json", "pnpm-lock.yaml"];
  if (!built || sources.some((name) => newest(join(web, name)) > built)) build();
}

function port(name, fallback) {
  return Number(process.env[name]) || fallback;
}

async function requireFree(number) {
  if (!(await busy(number))) return;
  const who = portOwner(number);
  const hint = number === 3000 ? "\nIf that is insa-url already running, open http://localhost:3000" : "";
  throw new Failure(
    `Port ${number} is already in use${who ? ` by:\n${who}` : "."}\n` +
      `Close that program, then start insa-url again. Nothing was stopped or changed.${hint}`,
  );
}

function responds(url) {
  return new Promise((done) => {
    const request = get(url, { agent: false, timeout: 60_000 }, (response) => {
      response.resume();
      done(response.statusCode === 200);
    });
    request.on("error", () => done(false));
    request.on("timeout", () => request.destroy());
  });
}

async function serve(mode, open) {
  const dev = mode === "dev";
  // The built app only accepts 3000; another port is a development convenience.
  const webPort = dev ? port("INSA_DEV_PORT", 3000) : 3000;
  const workerPort = port("INSA_WORKER_PORT", 8210);
  const address = `http://localhost:${webPort}`;

  if (!existsSync(next)) throw new Failure("The web app is not installed. Run: pnpm bootstrap");
  if (!dev && !existsSync(join(web, ".next", "BUILD_ID"))) {
    throw new Failure("The web app is not built. Run: pnpm build");
  }
  await requireFree(webPort);
  await requireFree(workerPort);

  const children = [];
  let stopping = false;

  const running = (child) => child.exitCode === null && child.signalCode === null;

  // Kills only the trees under the processes started here. A group can outlive the
  // process that led it, so elsewhere than Windows it is signalled either way.
  function killTree(child) {
    if (child.pid && (running(child) || ownGroup())) killGroup(child.pid);
  }

  // Windows ends children with their parent; elsewhere this process does it.
  let reaper;
  if (ownGroup()) {
    reaper = spawn(process.execPath, [join(root, "scripts", "platform.mjs"), "reap"], {
      detached: true,
      stdio: ["pipe", "ignore", "ignore"],
    });
    reaper.stdin.on("error", () => {});
    reaper.stdin.unref();
    reaper.unref();
  }

  let updates = null; // the updater and the server it is reached through

  async function stop(code, grace = 0) {
    if (stopping) return;
    stopping = true;
    process.exitCode = code;
    updates?.updater.close();
    updates?.server.close();
    updates?.server.closeAllConnections();
    // Give them a moment to finish on their own: on Windows Ctrl+C reached them too,
    // elsewhere they are asked here.
    children.forEach((child) => child.pid && endTree(child.pid));
    const deadline = Date.now() + grace;
    while (Date.now() < deadline && children.some(running)) {
      await new Promise((done) => setTimeout(done, 100));
    }
    children.forEach(killTree);
  }

  // An optional part may stop without taking the app down. Its stdin stays open for as
  // long as this process lives, which is how it knows to leave.
  function start(label, command, args, cwd, extra, optional = false) {
    const child = spawn(command, args, {
      cwd,
      env: { ...env, ...extra },
      stdio: [optional ? "pipe" : "ignore", "pipe", "pipe"],
      detached: ownGroup(),
    });
    children.push(child);
    if (child.pid) reaper?.stdin.write(`${child.pid}\n`);
    for (const stream of [child.stdout, child.stderr]) {
      createInterface({ input: stream }).on("line", (line) => console.log(`${label} | ${line}`));
    }
    child.on("error", (error) => {
      console.error(`Could not start the ${label.trim()}: ${error.message}`);
      if (!optional) stop(1);
    });
    child.on("exit", (code) => {
      // Give a Ctrl+C that reached the child first time to reach this process.
      setTimeout(() => {
        if (stopping || child.replaced) return;
        if (optional) {
          const what = label.startsWith("claude") ? "Claude access" : "Phone access";
          return console.error(`The ${label.trim()} part stopped (code ${code}). ${what} is off until a restart.`);
        }
        console.error(`The ${label.trim()} stopped (code ${code}). Shutting the other one down.`);
        stop(1);
      }, 300);
    });
    return child;
  }

  // SIGHUP is a closed window: Windows allows only a few seconds then.
  for (const signal of stopSignals()) process.on(signal, () => stop(0, signal === "SIGHUP" ? 500 : 3000));
  process.on("exit", () => children.forEach(killTree));

  // The environment's own interpreter rather than `uv run`: every extra process in
  // between is one that can outlive this script if it is killed outright.
  if (!bundledPython) step("Checking the worker", "uv", ["sync", "--frozen"], worker);
  // Set here rather than only by the launcher: installing and building rename the window
  // on the way, and Node cannot read what it was called before.
  if (isWindows()) process.title = windowTitle;
  const python = bundledPython || venvPython(worker);
  const uvicorn = ["-m", "uvicorn", "app.main:app", "--host", "127.0.0.1"];
  uvicorn.push("--port", String(workerPort), "--timeout-graceful-shutdown", "2");
  // yt-dlp needs a JavaScript program for YouTube. This one serves: in the installed app
  // it is the app itself, which ELECTRON_RUN_AS_NODE turns into Node.js.
  const javascript = { INSA_NODE: process.execPath, ELECTRON_RUN_AS_NODE: "1" };
  const startWorker = () => start("worker", python, uvicorn, worker, { INSA_PORT: String(workerPort), ...javascript });
  let workerProcess = startWorker();
  if (dev) {
    // Restarted from here: uvicorn's --reload leaves a process behind if this one is killed.
    let pending;
    watch(join(worker, "app"), { recursive: true }, (_, file) => {
      if (!file?.endsWith(".py")) return;
      clearTimeout(pending);
      pending = setTimeout(() => {
        if (stopping) return;
        console.log("worker | Code changed, restarting.");
        workerProcess.replaced = true;
        workerProcess.once("exit", () => {
          if (!stopping) workerProcess = startWorker();
        });
        killTree(workerProcess);
      }, 300);
    }).unref();
  }
  // Phone access: a process of its own, told what to do over a pipe that only it and
  // the web server know the name and key of.
  const secret = () => randomBytes(24).toString("hex");
  const channel = {
    INSA_GATEWAY_PIPE: socketPath(`insa-${secret().slice(0, 24)}`),
    INSA_GATEWAY_KEY: secret(),
  };
  // What Claude may read: another process of its own, told what to do the same way.
  const claudeChannel = {
    INSA_CLAUDE_PIPE: socketPath(`insa-${secret().slice(0, 24)}`),
    INSA_CLAUDE_KEY: secret(),
  };
  // Updates are done here, and asked for over another pipe of the same kind.
  const updateChannel = {
    INSA_UPDATE_PIPE: socketPath(`insa-${secret().slice(0, 24)}`),
    INSA_UPDATE_KEY: secret(),
  };
  const updater = createUpdater({
    root,
    home: process.env.INSA_HOME || root,
    running: async () => {
      const response = await fetch(`http://127.0.0.1:${workerPort}/api/stats`, { signal: AbortSignal.timeout(5000) });
      return response.ok ? (await response.json()).running : null;
    },
    quit: () => stop(0),
  });
  const server = createControlServer(updater, updateChannel.INSA_UPDATE_KEY);
  server.on("error", (error) => console.error(`Updates are not available: ${error.message}`));
  server.listen(updateChannel.INSA_UPDATE_PIPE, () => {
    if (!isWindows()) chmodSync(updateChannel.INSA_UPDATE_PIPE, 0o600);
  });
  updates = { updater, server };
  const gateway = join(root, "scripts", "gateway.mjs");
  start("phone ", process.execPath, [gateway], root, { ...channel, INSA_UPSTREAM_PORT: String(webPort) }, true);
  const claude = join(root, "scripts", "claude.mjs");
  start("claude", process.execPath, [claude], root, { ...claudeChannel, INSA_WORKER_PORT: String(workerPort) }, true);
  start("web   ", process.execPath, [...keepTitleArgs(), next, mode === "dev" ? "dev" : "start", "-H", "127.0.0.1", "-p", String(webPort)], web, {
    INSA_WORKER_PORT: String(workerPort),
    INSA_DEV_PORT: String(webPort),
    ...channel,
    ...claudeChannel,
    ...updateChannel,
  });

  const waiting = [`http://127.0.0.1:${workerPort}/api/health`, `http://127.0.0.1:${webPort}/`];
  const deadline = Date.now() + 180_000;
  for (const url of waiting) {
    while (!stopping && !(await responds(url))) {
      if (Date.now() > deadline) {
        console.error(`Nothing answered at ${url} after three minutes.`);
        return stop(1);
      }
      await new Promise((done) => setTimeout(done, 250));
    }
  }
  if (stopping) return;

  console.log(`\n  insa-url is ready at ${address}\n  Press Ctrl+C to stop.\n`);
  updater.start();
  if (open) {
    const [command, args] = openCommand(address);
    spawn(command, args, { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
  }
}

/** The desktop app against this checkout, installed and built first if needed. */
function runDesktop(args) {
  prepare();
  if (!bundledPython) step("Checking the worker", "uv", ["sync", "--frozen"], worker);
  if (!existsSync(join(electron, "path.txt"))) installDesktop();
  const program = join(electron, "dist", readFileSync(join(electron, "path.txt"), "utf8").trim());
  const clean = { ...env };
  delete clean.ELECTRON_RUN_AS_NODE;
  const child = spawn(program, [desktop, ...args], { cwd: root, env: clean, stdio: "inherit" });
  for (const signal of stopSignals()) process.on(signal, () => child.kill());
  child.on("exit", (code) => (process.exitCode = code ?? 1));
}

/** Started by the desktop app, which hears about everything over Node's IPC channel. */
function runApp() {
  if (!process.send) throw new Failure("The app mode is started by the desktop app. Run: node scripts/run.mjs desktop");
  const ports = { webPort: Number(process.env.INSA_APP_PORT), workerPort: Number(process.env.INSA_WORKER_PORT) };
  const app = startApp({
    root,
    env: process.env,
    parts: appParts(root, process.env, ports),
    send: (message) => process.connected && process.send(message, () => {}),
  });
  process.on("message", (message) => message?.type === "stop" && app.stop(0));
  // The shell is gone, however it went.
  process.on("disconnect", () => app.stop(0));
  for (const signal of stopSignals()) process.on(signal, () => app.stop(0));
  app.done.then((code) => {
    process.exitCode = code;
    if (process.connected) process.disconnect();
    setTimeout(() => process.exit(code), 2000).unref();
  });
}

const [mode = "start", ...flags] = process.argv.slice(2);
// After an update the page is already open. INSA_NO_OPEN is not used for that, because
// launch.cmd also reads it to decide whether to keep a failed window open.
const open = flags.includes("--open") && !process.env.INSA_NO_OPEN && !process.env.INSA_NO_BROWSER;
const [major, minor] = process.versions.node.split(".").map(Number);

try {
  if (major < 20 || (major === 20 && minor < 9)) {
    throw new Failure(`Node.js ${process.versions.node} is too old. Install 20.9 or newer from https://nodejs.org`);
  }
  if (mode === "install") install();
  else if (mode === "build") build();
  else if (mode === "check") check();
  else if (mode === "desktop") runDesktop(flags);
  else if (mode === "app") runApp();
  else if (mode === "launch") {
    // Checked before anything is installed or rebuilt under a running app.
    await requireFree(3000);
    prepare();
    await serve("start", open);
  } else if (mode === "dev" || mode === "start") await serve(mode, open);
  else throw new Failure(`Unknown command "${mode}".`);
} catch (error) {
  if (!(error instanceof Failure)) throw error;
  console.error(`\n${error.message}`);
  process.exitCode = 1;
}
