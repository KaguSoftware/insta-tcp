// Makes the Python environment of the installed Mac app (CONTRACT.md, "Desktop app").
// The app runs this on first launch and install.sh before it replaces the app.
//   INSA_HOME=<folder> node scripts/setup.mjs [--plain]   one JSON line per step, or plain words
//   INSA_HOME=<folder> node scripts/setup.mjs --name      the name of the environment
//   INSA_HOME=<folder> node scripts/setup.mjs --tidy <name>   removes every other environment
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { release as systemRelease } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const NEEDED_BYTES = 3 * 1024 ** 3;
const RETRY_WAITS_MS = [2000, 5000, 10_000];
const STALE_MS = 10 * 60_000;
const BEAT_MS = 10_000;
const NAME = /^venv-[0-9a-f]{16}$/;
const IMPORTS = "import av, ctranslate2, fastapi, faster_whisper, onnxruntime, rapidocr, uvicorn, yt_dlp";

/** A problem with words for the person. */
export class SetupError extends Error {
  constructor(message, hint) {
    super(message);
    this.hint = hint;
  }
}

const sleepFor = (ms) => new Promise((done) => setTimeout(done, ms));

function pinnedPython(payload) {
  const { python } = JSON.parse(readFileSync(join(payload, "versions.json"), "utf8"));
  if (!/^\d+\.\d+\.\d+$/.test(python)) throw new Error("versions.json has no Python version.");
  return python;
}

/**
 * The same packages, Python and processor give the same name, so an update that changes
 * none of them downloads nothing. The project's own version is left out for that reason.
 */
export function environmentKey(lock, python, arch) {
  const packages = lock
    .replaceAll("\r\n", "\n")
    .replace(/(\nname = "insa-url-worker"\nversion = )"[^"\n]*"/, '$1""');
  return createHash("sha256").update(`${packages}\0${python}\0${arch}`).digest("hex").slice(0, 16);
}

export function environment(home, payload, arch = process.arch) {
  const lock = readFileSync(join(payload, "worker", "uv.lock"), "utf8");
  const name = `venv-${environmentKey(lock, pinnedPython(payload), arch)}`;
  const folder = join(home, "runtime", name);
  const python = join(folder, "bin", "python");
  // The interpreter is a link into runtime/python: it counts only while that is there.
  const complete = existsSync(join(folder, ".complete")) && existsSync(python);
  return { name, python, complete };
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};

const readOr = (path, otherwise) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return otherwise;
  }
};

/** Removes a lock whose owner is gone. Renaming first means only one run can win. */
function takeOver(path, seen) {
  const aside = `${path}.${process.pid}`;
  try {
    renameSync(path, aside);
  } catch {
    return;
  }
  // Another run may have replaced the stale lock in between: then it goes back.
  if (readOr(aside, seen) !== seen) {
    try {
      linkSync(aside, path);
    } catch {}
  }
  rmSync(aside, { force: true });
}

/** Holds <home>/runtime/setup.lock while `work` runs, waiting for another run first. */
async function locked(home, { sleep = sleepFor, waiting = () => {} }, work) {
  const runtime = join(home, "runtime");
  mkdirSync(runtime, { recursive: true });
  const path = join(runtime, "setup.lock");
  const mine = String(process.pid);
  const draft = join(runtime, `setup.lock.${mine}.new`);
  writeFileSync(draft, mine);
  try {
    for (let told = false; ; ) {
      try {
        // Appears with its contents, or not at all.
        linkSync(draft, path);
        break;
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
      const owner = readOr(path, null);
      if (owner === null) continue;
      let age = 0;
      try {
        age = Date.now() - statSync(path).mtimeMs;
      } catch {
        continue;
      }
      // The age covers a process id that was given to another program after a restart.
      if (!/^\d+$/.test(owner) || !alive(Number(owner)) || age > STALE_MS) {
        takeOver(path, owner);
        continue;
      }
      if (!told) waiting();
      told = true;
      await sleep(1000);
    }
  } finally {
    rmSync(draft, { force: true });
  }
  const release = () => {
    if (readOr(path, null) === mine) rmSync(path, { force: true });
  };
  const beat = setInterval(() => {
    try {
      const now = new Date();
      utimesSync(path, now, now);
    } catch {}
  }, BEAT_MS);
  beat.unref();
  process.once("exit", release);
  try {
    return await work();
  } finally {
    clearInterval(beat);
    process.removeListener("exit", release);
    release();
  }
}

const children = new Set();

/** Runs a program, passes what it prints to stderr and keeps the end of it. */
function runProgram(command, args, { cwd, env }) {
  return new Promise((done) => {
    const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    children.add(child);
    let output = "";
    for (const stream of [child.stdout, child.stderr]) {
      stream.on("data", (chunk) => {
        process.stderr.write(chunk);
        output = (output + chunk).slice(-4000);
      });
    }
    child.on("error", (error) => {
      children.delete(child);
      done({ code: 1, output: error.message });
    });
    child.on("close", (code) => {
      children.delete(child);
      done({ code: code ?? 1, output });
    });
  });
}

const freeSpace = (path) => {
  const { bavail, bsize } = statfsSync(path);
  return bavail * bsize;
};

const noSpace = (output) => /no space left|os error 28|ENOSPC/i.test(output);
const lastLine = (output) => output.trim().split("\n").pop()?.trim().slice(0, 300) ?? "";

const tooLittleSpace = () =>
  new SetupError(
    "There is not enough free disk space.",
    "Free at least 3 GB, and about 3 GB more for the speech models, then try again.",
  );

/** Environments that were never finished are of no use, whoever started them. */
function removeHalfMade(runtime) {
  for (const name of readdirSync(runtime)) {
    if (NAME.test(name) && !existsSync(join(runtime, name, ".complete"))) {
      rmSync(join(runtime, name), { recursive: true, force: true });
    }
  }
}

export async function setup({
  home,
  payload,
  report = () => {},
  run = runProgram,
  freeBytes = freeSpace,
  sleep = sleepFor,
  platform = process.platform,
  arch = process.arch,
  osRelease = systemRelease(),
  env = process.env,
}) {
  // Someone who dragged the app in from the disk image has not been asked before.
  if (platform === "darwin") {
    // Darwin 23 is macOS 14, and 22.6 is macOS 13.5.
    const [oldest, needed, name] = arch === "arm64" ? [23, "14", "Apple silicon"] : [22.6, "13.5", "Intel"];
    if (Number.parseFloat(osRelease) < oldest) {
      throw new SetupError(`insa-url needs macOS ${needed} or newer on an ${name} Mac.`, "Update macOS, then open insa-url again.");
    }
  }
  const version = pinnedPython(payload);
  const { name } = environment(home, payload, arch);
  const runtime = join(home, "runtime");
  const folder = join(runtime, name);
  const done = () => report("done", "Everything is ready.");

  await locked(home, { sleep, waiting: () => report("python", "Waiting for another setup to finish.") }, async () => {
    if (environment(home, payload, arch).complete) return done();
    removeHalfMade(runtime);
    rmSync(folder, { recursive: true, force: true });
    if (freeBytes(runtime) < NEEDED_BYTES) throw tooLittleSpace();

    const uv = join(payload, "bin", "uv");
    if (!existsSync(uv)) {
      throw new SetupError("A part of insa-url is missing.", "Download insa-url again and replace this copy.");
    }
    const cache = join(runtime, `cache-${name}`);
    const childEnv = {
      ...env,
      // Nothing on this Mac is used or changed.
      UV_PYTHON_INSTALL_DIR: join(runtime, "python"),
      UV_PROJECT_ENVIRONMENT: folder,
      UV_CACHE_DIR: cache,
      UV_LINK_MODE: "copy",
      UV_HTTP_TIMEOUT: env.UV_HTTP_TIMEOUT ?? "120",
    };
    for (const key of ["VIRTUAL_ENV", "PYTHONPATH", "PYTHONHOME", "ELECTRON_RUN_AS_NODE"]) delete childEnv[key];
    const options = { cwd: join(payload, "worker"), env: childEnv };

    // What has arrived stays in the cache, so a new attempt goes on from there.
    async function fetchWithRetries(args, message) {
      for (let attempt = 0; ; attempt++) {
        const { code, output } = await run(uv, args, options);
        if (code === 0) return;
        if (noSpace(output)) throw tooLittleSpace();
        if (attempt === RETRY_WAITS_MS.length) {
          throw new SetupError(
            `${message} ${lastLine(output)}`.trim(),
            "Check your internet connection, then try again.",
          );
        }
        await sleep(RETRY_WAITS_MS[attempt]);
      }
    }

    report("python", "Downloading Python.");
    await fetchWithRetries(
      ["python", "install", version, "--no-config", "--no-bin", "--managed-python"],
      "Python could not be installed.",
    );
    report("packages", "Installing the speech packages. This can take a few minutes.");
    await fetchWithRetries(
      [
        "sync",
        "--frozen",
        "--no-config",
        "--no-default-groups",
        "--managed-python",
        "--no-build",
        "--compile-bytecode",
        "--python",
        version,
      ],
      "The speech packages could not be installed.",
    );

    report("checking", "Checking that everything works.");
    const python = join(folder, "bin", "python");
    const check = await run(python, ["-c", IMPORTS], options);
    if (check.code !== 0) {
      throw new SetupError(
        `The speech packages do not work on this Mac. ${lastLine(check.output)}`.trim(),
        "Check that macOS is up to date, then try again.",
      );
    }
    // The app's Python files are inside its signed bundle: a __pycache__ written there
    // would break the signature, so this environment writes none.
    const site = join(folder, "lib", `python${version.split(".").slice(0, 2).join(".")}`, "site-packages");
    mkdirSync(site, { recursive: true });
    writeFileSync(join(site, "insa-url.pth"), "import sys; sys.dont_write_bytecode = True\n");
    writeFileSync(join(folder, ".complete"), `${version} ${arch}\n`);
    rmSync(cache, { recursive: true, force: true });
    done();
  });
  return environment(home, payload, arch);
}

/** Removes every environment except `keep`, and what was downloaded to make them. */
export async function tidy(home, keep, { sleep } = {}) {
  if (!NAME.test(keep ?? "")) throw new SetupError("That is not the name of an environment.", "Nothing was removed.");
  await locked(home, { sleep }, async () => {
    const runtime = join(home, "runtime");
    // Nothing goes unless the one to keep is really there.
    if (!existsSync(join(runtime, keep, ".complete"))) return;
    for (const name of readdirSync(runtime)) {
      const unused = (NAME.test(name) && name !== keep) || name.startsWith("cache-venv-");
      if (unused) rmSync(join(runtime, name), { recursive: true, force: true });
    }
  });
}

async function main(args) {
  const plain = args.includes("--plain");
  // Whoever reads this may stop listening; the work goes on.
  for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) {
    process.on(signal, () => {
      for (const child of children) child.kill();
      process.exit(code);
    });
  }
  const say = (stage, message, hint) => {
    const line = plain ? [message, hint].filter(Boolean).join(" ") : JSON.stringify({ stage, message, hint });
    process.stdout.write(`${line}\n`);
  };
  try {
    const home = process.env.INSA_HOME;
    if (!home) throw new SetupError("INSA_HOME is not set.", "Open insa-url itself instead of running this.");
    const payload = dirname(dirname(fileURLToPath(import.meta.url)));
    if (args.includes("--name")) process.stdout.write(`${environment(home, payload).name}\n`);
    else if (args.includes("--tidy")) await tidy(home, args[args.indexOf("--tidy") + 1]);
    else await setup({ home, payload, report: say });
  } catch (error) {
    if (error instanceof SetupError) say("failed", error.message, error.hint);
    else if (error.code === "ENOSPC") say("failed", tooLittleSpace().message, tooLittleSpace().hint);
    else say("failed", `insa-url could not be set up. ${error.message}`, "Try again. If it happens again, install insa-url anew.");
    process.exitCode = 1;
  }
}

// Not when the app only imports `environment`.
const asked = process.argv[1];
if (asked && existsSync(asked) && import.meta.url === pathToFileURL(realpathSync(asked)).href) {
  await main(process.argv.slice(2));
}
