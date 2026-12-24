// Updates of the installed app (CONTRACT.md, "Updates"). The runner does this, because it
// is what starts and stops everything else. A development copy never updates itself.
//
// Nothing fetched here is run unless it came from this repository's releases over https
// and matches the SHA-256 published beside it, checked again right before it runs.
import { spawn as spawnProcess } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

const REPOSITORY = "KaguSoftware/insta-tcp";
const FIRST_CHECK_MS = 20_000;
const CHECK_EVERY_MS = 86_400_000;
const IDLE_MS = 60_000;
const QUIT_DELAY_MS = 1500;
const LIMITS = { release: 2 ** 21, checksum: 4096, "insa-url-windows.exe": 500 * 2 ** 20, "install.sh": 2 ** 20 };

/**
 * Where releases are read from. The automated installer tests serve their own from this
 * computer: only a plain 127.0.0.1 address is accepted, so redirecting an installed app
 * takes control of both the user's environment and a server on this machine.
 */
export function releaseSource(env = {}) {
  const local = env.INSA_UPDATE_SOURCE;
  if (local && /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(local)) {
    return { latest: `${local}/releases/latest`, downloads: `${local}/download`, local };
  }
  return {
    latest: `https://api.github.com/repos/${REPOSITORY}/releases/latest`,
    downloads: `https://github.com/${REPOSITORY}/releases/download`,
    local: null,
  };
}

/** Whether a redirect may be followed there. */
function onGitHub(url, source) {
  const at = new URL(url);
  if (source.local && at.origin === source.local) return true;
  return (
    at.protocol === "https:" &&
    !at.port &&
    !at.username &&
    !at.password &&
    (at.hostname === "github.com" || at.hostname.endsWith(".githubusercontent.com"))
  );
}

/** [major, minor, patch], or null for anything that is not exactly that. */
export function parseVersion(text) {
  const found = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/.exec(String(text));
  return found ? found.slice(1).map(Number) : null;
}

/** Above zero when `a` is newer. Anything unreadable is never newer. */
export function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return 0;
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

/** A problem with what was fetched, as opposed to not reaching it at all. */
class Refused extends Error {}

const problem = (code, message, hint) => ({ code, message, hint });
const answer = (status, code, message, hint) => ({ status, body: { error: problem(code, message, hint) } });
const releasesPage = `https://github.com/${REPOSITORY}/releases`;
const notInstalled = (reason) =>
  problem(
    "update_failed",
    `The update did not install.${reason ? ` ${reason}` : ""}`,
    `The version you had still works. Try again, or download it from ${releasesPage}`,
  );

async function sha256(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

function readText(path) {
  try {
    return readFileSync(path, "utf8").replace(/^\uFEFF/, "");
  } catch {
    return null;
  }
}

/** Runs the Mac installer and, if it fails, records why and opens the app if it is gone. */
const MAC_HELPER = `
installer="$1" log="$2" result="$3" app="$4"
/bin/bash "$installer" >"$log" 2>&1 </dev/null && exit 0
mkdir -p "$(dirname "$result")"
tr '\\r' '\\n' <"$log" | grep '[A-Za-z]' | tail -n 2 | tr '\\n' ' ' >"$result"
/usr/bin/pgrep -f "$app/Contents/MacOS/" >/dev/null 2>&1 || /usr/bin/open "$app"
exit 1
`;

// What would make the reopened app start as plain Node, or with this run's ports and key.
const OURS = [
  "INSA_APP_KEY",
  "INSA_APP_PORT",
  "INSA_WORKER_PORT",
  "INSA_LIFELINE",
  "INSA_APP_PATH",
];

export function createUpdater({
  root, // the app's own folder, which holds VERSION
  home, // INSA_HOME
  env = process.env,
  platform = process.platform,
  fetch = globalThis.fetch,
  spawn = spawnProcess,
  running, // async: how many jobs are being worked on
  quit, // stops the app the normal way
  now = Date.now,
  temp = tmpdir(),
  userHome = homedir(),
  pids = [process.pid, process.ppid],
  firstCheckMs = FIRST_CHECK_MS,
  checkEveryMs = CHECK_EVERY_MS,
  quitDelayMs = QUIT_DELAY_MS,
}) {
  const supported = Boolean(env.INSA_PYTHON) && (platform === "win32" || platform === "darwin");
  const source = releaseSource(env);
  const installedText = readText(join(root, "VERSION")) ?? "";
  let version = installedText.trim().split(/\s+/)[0];
  if (!version) {
    try {
      version = JSON.parse(readText(join(root, "package.json"))).version;
    } catch {
      version = "";
    }
  }

  const updates = join(home, "updates");
  const stateFile = join(home, "data", "update.json");
  const resultFile = join(home, "data", "update-result.txt");
  const assetName = platform === "win32" ? "insa-url-windows.exe" : "install.sh";

  let saved = { auto: true, error: null, pending: null, helper: null };
  let state = "idle";
  let latest = null;
  let progress = null;
  let checkedAt = null;
  let checkError = null;
  let ready = null; // { version, file, sha256 }
  let job = null; // the check under way
  let manual = false;
  let claimed = false; // an install is being started
  let quitting = null;
  let closed = false;
  const timers = [];
  const abort = new AbortController();

  function save() {
    try {
      mkdirSync(dirname(stateFile), { recursive: true });
      writeFileSync(`${stateFile}.tmp`, JSON.stringify(saved));
      renameSync(`${stateFile}.tmp`, stateFile);
    } catch (error) {
      console.error(`Could not save the update settings: ${error.message}`);
    }
  }

  const remove = (path) => {
    try {
      rmSync(path, { recursive: true, force: true });
    } catch {} // Still in use; the next start tries again.
  };

  /** Removes downloads other than the one to keep. */
  function clean(keep) {
    let names = [];
    try {
      names = readdirSync(updates);
    } catch {}
    for (const name of names) if (name !== keep) remove(join(updates, name));
  }

  // Right after an update the setup file that did it is still running, so this is tried
  // again later.
  function removeHelper() {
    if (!saved.helper) return;
    if (basename(saved.helper).startsWith("insa-url-update-")) remove(saved.helper);
    if (existsSync(saved.helper)) return;
    saved.helper = null;
    save();
  }

  /** What came of an install that was started before this run. */
  function reconcile() {
    try {
      const kept = JSON.parse(readText(stateFile));
      saved = { ...saved, ...kept, auto: kept.auto !== false };
    } catch {}
    const reason = readText(resultFile);
    if (saved.pending) {
      if (compareVersions(version, saved.pending.version) >= 0) saved.error = null;
      else saved.error = notInstalled(reason?.trim().slice(0, 300) || "It was interrupted.");
      saved.pending = null;
    }
    remove(resultFile);
    save();
    removeHelper();
    // Partial and outdated downloads.
    let names = [];
    try {
      names = readdirSync(updates);
    } catch {}
    for (const name of names) {
      if (compareVersions(name, version) <= 0) remove(join(updates, name));
    }
  }

  const snapshot = () => ({
    supported,
    auto: saved.auto,
    version,
    latest,
    state,
    progress,
    checkedAt,
    error: supported ? (checkError ?? saved.error) : null,
  });

  /** GET with redirects followed by hand, so that none leads away from GitHub. */
  async function get(url, signal) {
    let at = url;
    for (let hop = 0; hop < 6; hop++) {
      const response = await fetch(at, { redirect: "manual", headers: { "User-Agent": "insa-url" }, signal });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const next = new URL(response.headers.get("location") ?? "", at).href;
        await response.body?.cancel();
        if (!onGitHub(next, source)) throw new Refused("The download was sent somewhere else.");
        at = next;
        continue;
      }
      if (!response.ok) throw new Refused(`GitHub answered ${response.status}.`);
      return response;
    }
    throw new Refused("The download was redirected too often.");
  }

  /** Passes the body to `take` in pieces, within a size limit and never stalling for long. */
  async function read(url, limit, take) {
    const idle = new AbortController();
    let timer;
    const alive = () => {
      clearTimeout(timer);
      timer = setTimeout(() => idle.abort(), IDLE_MS);
    };
    alive();
    try {
      const response = await get(url, AbortSignal.any([abort.signal, idle.signal]));
      let size = 0;
      for await (const chunk of response.body) {
        alive();
        size += chunk.length;
        if (size > limit) throw new Refused("The download is larger than it can be.");
        await take(chunk, size);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  async function text(url, limit) {
    const chunks = [];
    await read(url, limit, (chunk) => void chunks.push(chunk));
    return Buffer.concat(chunks).toString();
  }

  /** The release's asset of that name, only if it lives exactly where it should. */
  function asset(release, tag, name) {
    const found = release.assets?.find((entry) => entry?.name === name);
    if (!found) throw new Refused(`The release has no ${name}.`);
    if (found.browser_download_url !== `${source.downloads}/${tag}/${name}`) {
      throw new Refused("The release points somewhere else for its files.");
    }
    return found;
  }

  /** True when the file is what was published; otherwise it is deleted. */
  async function verified(file, wanted) {
    if ((await sha256(file).catch(() => null)) === wanted) return true;
    remove(file);
    return false;
  }

  /** An installer that would fetch another version than the one asked for is no use. */
  function pinned(file, wanted) {
    if (platform !== "darwin") return;
    if (readText(file)?.split("\n").includes(`VERSION="${wanted}"`)) return;
    remove(file);
    throw new Refused("The installer is for another version.");
  }

  async function download(release, tag, wanted) {
    const main = asset(release, tag, assetName);
    const beside = asset(release, tag, `${assetName}.sha256`);
    const published = await text(beside.browser_download_url, LIMITS.checksum);
    const hash = /^([0-9a-f]{64})(\s|$)/i.exec(published)?.[1].toLowerCase();
    const digest = /^sha256:([0-9a-f]{64})$/i.exec(main.digest ?? "")?.[1].toLowerCase();
    if (!hash || (main.digest && digest !== hash)) throw new Refused("The published checksum does not add up.");

    const folder = join(updates, wanted);
    const file = join(folder, assetName);
    clean(wanted);
    if (!(await verified(file, hash))) {
      state = "downloading";
      progress = 0;
      mkdirSync(folder, { recursive: true });
      const part = `${file}.part`;
      const running = createHash("sha256");
      const out = await open(part, "w");
      try {
        await read(main.browser_download_url, LIMITS[assetName], async (chunk, size) => {
          running.update(chunk);
          await out.writeFile(chunk);
          progress = main.size > 0 ? Math.min(1, size / main.size) : null;
        });
        await out.close();
        if (running.digest("hex") !== hash) throw new Refused("The download does not match its checksum.");
        renameSync(part, file);
      } catch (error) {
        await out.close().catch(() => {});
        remove(part);
        throw error;
      }
    }
    pinned(file, wanted);
    return { version: wanted, file, sha256: hash };
  }

  async function look() {
    const release = JSON.parse(await text(source.latest, LIMITS.release));
    const tag = String(release.tag_name);
    const found = tag.startsWith("v") ? tag.slice(1) : "";
    if (!parseVersion(found) || release.draft || release.prerelease) {
      throw new Refused("The newest release could not be read.");
    }
    latest = found;
    checkedAt = new Date(now()).toISOString();
    if (compareVersions(found, version) <= 0) {
      ready = null;
      clean();
      return;
    }
    ready = await download(release, tag, found);
  }

  /** Checks and downloads in the background. Failures are only told if a person asked. */
  function check(asked) {
    if (!supported || closed || state === "installing" || claimed) return job;
    if (asked) {
      manual = true;
      checkError = null;
      if (saved.error) {
        saved.error = null;
        save();
      }
    }
    if (job) return job;
    state = "checking";
    job = look()
      .catch((error) => {
        if (!manual || closed) return;
        checkError =
          error instanceof Refused || error instanceof SyntaxError || error?.syscall
            ? problem("update_failed", `The update could not be fetched. ${error.message}`, `Try again later, or download it from ${releasesPage}`)
            : problem("network", "GitHub could not be reached.", "Check your internet connection, then try again.");
      })
      .finally(() => {
        state = ready ? "ready" : "idle";
        progress = null;
        manual = false;
        job = null;
      });
    return job;
  }

  /** Waits until the process is really there, or says why it is not. */
  const started = (child) =>
    new Promise((done, fail) => {
      child.once("spawn", done);
      child.once("error", fail);
    });

  function helperEnv() {
    const clear = [
      "INSA_HOME",
      "INSA_PYTHON",
      "INSA_NO_BROWSER",
      "INSA_UPDATE_PIPE",
      "INSA_UPDATE_KEY",
      "INSA_GATEWAY_PIPE",
      "INSA_GATEWAY_KEY",
      "PYTHONPATH",
      "PYTHONHOME",
      "PYTHONUTF8",
      "PYTHONUNBUFFERED",
      ...OURS,
    ];
    // The Mac installer would take its files from there instead of from GitHub.
    if (!source.local) clear.push("INSA_RELEASE_URL");
    const keep = ([name]) => !clear.includes(name.toUpperCase()) && !/^(ELECTRON|NODE)_/i.test(name);
    return Object.fromEntries(Object.entries(env).filter(keep));
  }

  // setup.cs and install.ps1 kill whatever runs from the install folder, so the setup
  // file is copied out of it first.
  async function launchWindows() {
    const folder = mkdtempSync(join(temp, "insa-url-update-"));
    const copy = join(folder, assetName);
    copyFileSync(ready.file, copy);
    if (!(await verified(copy, ready.sha256))) throw new Refused("The copy does not match its checksum.");
    saved.helper = folder;
    save();
    const args = ["--update", "--dir", home, ...pids.flatMap((pid) => ["--wait", String(pid)])];
    const child = spawn(copy, args, { cwd: folder, env: helperEnv(), detached: true, stdio: "ignore" });
    await started(child);
    child.unref();
    // It waits for this process and for the cmd.exe running launch.cmd to be gone.
    quitting = setTimeout(quit, quitDelayMs);
  }

  // The Mac installer closes the app itself, once everything has arrived. Until then
  // this runner stays, and hears about a failure first hand.
  async function launchMac() {
    const log = join(home, "logs", "update.log");
    mkdirSync(dirname(log), { recursive: true });
    // Where this copy is, as the desktop app says. The installer replaces it there.
    const app = env.INSA_APP_PATH || join(userHome, "Applications", "insa-url.app");
    const args = ["-c", MAC_HELPER, "insa-update", ready.file, log, resultFile, app];
    // Detached: a session of its own, which stopping the app does not reach.
    const child = spawn("/bin/bash", args, {
      cwd: home,
      env: { ...helperEnv(), INSA_UPDATE: "1", INSA_APP_PATH: app },
      detached: true,
      stdio: "ignore",
    });
    await started(child);
    child.unref();
    child.once("exit", (code) => {
      if (closed || code === 0) return;
      saved.error = notInstalled(readText(resultFile)?.trim().slice(0, 300));
      saved.pending = null;
      remove(resultFile);
      save();
      state = ready ? "ready" : "idle";
    });
  }

  async function install() {
    const unready = () => answer(409, "not_ready", "There is no update ready to install.", "Check for updates first.");
    if (state !== "ready" || !ready || claimed) return unready();
    claimed = true;
    try {
      let count;
      try {
        count = await running();
      } catch {
        count = null;
      }
      if (typeof count !== "number") {
        return answer(503, "update_failed", "insa-url could not tell whether it is still working.", "Try again in a moment.");
      }
      if (count > 0) return answer(409, "busy", "insa-url is still working on a transcript.", "Update when it has finished.");
      if (!(await verified(ready.file, ready.sha256))) {
        ready = null;
        state = "idle";
        return answer(409, "update_failed", "The downloaded update was damaged and has been deleted.", "Check for updates again.");
      }
      checkError = null;
      saved.error = null;
      saved.pending = { version: ready.version };
      save();
      state = "installing";
      await (platform === "win32" ? launchWindows() : launchMac());
      return { status: 202, body: snapshot() };
    } catch (error) {
      saved.pending = null;
      saved.error = notInstalled(error.message);
      save();
      state = ready ? "ready" : "idle";
      return { status: 500, body: { error: saved.error } };
    } finally {
      claimed = false;
    }
  }

  async function control(method, path, body) {
    const route = `${method} ${path}`;
    if (route === "GET /update") return { status: 200, body: snapshot() };
    if (!["PUT /update", "POST /update/check", "POST /update/install"].includes(route)) {
      return answer(404, "not_found", "There is nothing here.", "Reload the page.");
    }
    if (!supported) {
      return answer(409, "not_ready", "This copy of insa-url does not update itself.", "Only the installed app does.");
    }
    if (route === "POST /update/install") return install();
    if (route === "POST /update/check") {
      check(true);
      return { status: 200, body: snapshot() };
    }
    if (typeof body?.auto !== "boolean") {
      return answer(400, "bad_request", "The request was not valid.", "Reload the page.");
    }
    const turnedOn = body.auto && !saved.auto;
    saved.auto = body.auto;
    save();
    if (turnedOn) check(false);
    return { status: 200, body: snapshot() };
  }

  if (supported) reconcile();

  return {
    control,
    /** Called once the app is ready: look shortly, then once a day. */
    start() {
      if (!supported || closed) return;
      const tick = () => saved.auto && check(false);
      const first = () => {
        removeHelper();
        tick();
      };
      timers.push(setTimeout(first, firstCheckMs).unref(), setInterval(tick, checkEveryMs).unref());
    },
    /** Settles when the check under way has finished. */
    idle: () => job ?? Promise.resolve(),
    close() {
      closed = true;
      timers.forEach(clearTimeout);
      clearTimeout(quitting);
      abort.abort();
    },
  };
}
