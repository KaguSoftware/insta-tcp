import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";

import { environment, environmentKey, setup, tidy } from "./setup.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const made = [];
afterEach(() => {
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const lock = (own, av = "18.0.0") =>
  `[[package]]\nname = "av"\nversion = "${av}"\n\n[[package]]\nname = "insa-url-worker"\nversion = "${own}"\n`;

function place(files = {}) {
  const root = mkdtempSync(join(tmpdir(), "insa-setup-"));
  made.push(root);
  const payload = join(root, "payload");
  const home = join(root, "home");
  const all = { "versions.json": '{"python":"3.12.13"}', "worker/uv.lock": lock("0.2.0"), "bin/uv": "", ...files };
  for (const [name, text] of Object.entries(all)) {
    mkdirSync(dirname(join(payload, name)), { recursive: true });
    writeFileSync(join(payload, name), text);
  }
  return { root, payload, home };
}

/** Stands in for uv and Python. `fail` says which calls fail, and how. */
function fakeRun(fail = () => null) {
  const calls = [];
  const run = async (command, args, { env, cwd }) => {
    calls.push({ command, args, env, cwd });
    const output = fail(args, calls.length);
    if (output !== null) return { code: 1, output };
    if (args[0] === "sync") {
      mkdirSync(join(env.UV_PROJECT_ENVIRONMENT, "bin"), { recursive: true });
      writeFileSync(join(env.UV_PROJECT_ENVIRONMENT, "bin", "python"), "");
      mkdirSync(env.UV_CACHE_DIR, { recursive: true });
    }
    return { code: 0, output: "" };
  };
  return { calls, run };
}

function start(at, extra = {}) {
  const stages = [];
  const waits = [];
  const fake = extra.fake ?? fakeRun();
  const result = setup({
    home: at.home,
    payload: at.payload,
    report: (stage) => stages.push(stage),
    run: fake.run,
    freeBytes: () => 100 * 1024 ** 3,
    sleep: async (ms) => void waits.push(ms),
    platform: "linux",
    arch: "arm64",
    env: { PATH: "x", PYTHONPATH: "y", ELECTRON_RUN_AS_NODE: "1" },
    ...extra,
  });
  return { result, stages, waits, calls: fake.calls };
}

test("the name follows the packages, Python and the processor, not the app's version", () => {
  const key = environmentKey(lock("0.2.0"), "3.12.13", "arm64");
  assert.equal(environmentKey(lock("0.3.1"), "3.12.13", "arm64"), key);
  assert.equal(environmentKey(lock("0.2.0").replaceAll("\n", "\r\n"), "3.12.13", "arm64"), key);
  assert.notEqual(environmentKey(lock("0.2.0", "18.1.0"), "3.12.13", "arm64"), key);
  assert.notEqual(environmentKey(lock("0.2.0"), "3.12.14", "arm64"), key);
  assert.notEqual(environmentKey(lock("0.2.0"), "3.12.13", "x64"), key);
});

test("the repository's lock file still names the project the way the name expects", () => {
  const real = readFileSync(join(here, "..", "worker", "uv.lock"), "utf8").replaceAll("\r\n", "\n");
  assert.match(real, /\nname = "insa-url-worker"\nversion = "[^"]+"\n/);
});

test("makes the environment, step by step, and marks it complete at the end", async () => {
  const at = place();
  const before = environment(at.home, at.payload, "arm64");
  assert.equal(before.complete, false);
  const { result, stages, calls } = start(at);
  const after = await result;
  assert.deepEqual(stages, ["python", "packages", "checking", "done"]);
  assert.equal(after.complete, true);
  assert.equal(after.name, before.name);
  assert.equal(after.python, join(at.home, "runtime", after.name, "bin", "python"));
  const sync = calls[1];
  for (const flag of ["--frozen", "--no-config", "--no-default-groups", "--managed-python", "--no-build", "--compile-bytecode"]) {
    assert.ok(sync.args.includes(flag), flag);
  }
  assert.equal(sync.env.UV_LINK_MODE, "copy");
  assert.equal(sync.env.UV_PYTHON_INSTALL_DIR, join(at.home, "runtime", "python"));
  assert.equal(sync.env.PYTHONPATH, undefined);
  assert.equal(sync.env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(sync.cwd, join(at.payload, "worker"));
  assert.deepEqual(readdirSync(join(at.home, "runtime")), [after.name]);
  const site = join(at.home, "runtime", after.name, "lib", "python3.12", "site-packages");
  assert.match(readFileSync(join(site, "insa-url.pth"), "utf8"), /dont_write_bytecode/);

  const again = start(at);
  await again.result;
  assert.deepEqual(again.stages, ["done"]);
  assert.equal(again.calls.length, 0);
});

test("an interrupted download is tried again, three times at most", async () => {
  const at = place();
  const twice = start(at, { fake: fakeRun((args, call) => (args[0] === "sync" && call < 4 ? "timed out" : null)) });
  assert.equal((await twice.result).complete, true);
  assert.deepEqual(twice.waits, [2000, 5000]);

  const other = place();
  const always = start(other, { fake: fakeRun((args) => (args[0] === "sync" ? "connection reset" : null)) });
  await assert.rejects(always.result, /could not be installed\. connection reset/);
  assert.equal(always.calls.filter((call) => call.args[0] === "sync").length, 4);
  assert.equal(environment(other.home, other.payload, "arm64").complete, false);
  assert.ok(!existsSync(join(other.home, "runtime", "setup.lock")));
});

test("a full disk is not tried again", async () => {
  const full = start(place(), { fake: fakeRun(() => "No space left on device (os error 28)") });
  await assert.rejects(full.result, /disk space/);
  assert.equal(full.calls.length, 1);
  const before = start(place(), { freeBytes: () => 1024 });
  await assert.rejects(before.result, /disk space/);
  assert.equal(before.calls.length, 0);
});

test("a half-made environment is removed, and a failed check leaves none complete", async () => {
  const at = place();
  const { name } = environment(at.home, at.payload, "arm64");
  const runtime = join(at.home, "runtime");
  for (const left of [name, "venv-0123456789abcdef"]) mkdirSync(join(runtime, left), { recursive: true });
  writeFileSync(join(runtime, name, "junk"), "");
  const broken = start(at, { fake: fakeRun((args) => (args[0] === "-c" ? "ImportError: av" : null)) });
  await assert.rejects(broken.result, /do not work on this Mac\. ImportError: av/);
  assert.ok(!existsSync(join(runtime, "venv-0123456789abcdef")));
  assert.ok(!existsSync(join(runtime, name, "junk")));
  assert.equal(environment(at.home, at.payload, "arm64").complete, false);
});

test("an old macOS is told apart before anything is downloaded", async () => {
  const old = start(place(), { platform: "darwin", osRelease: "22.6.0" });
  await assert.rejects(old.result, /macOS 14 or newer/);
  assert.equal(old.calls.length, 0);
  const intel = start(place(), { platform: "darwin", arch: "x64", osRelease: "22.6.0" });
  assert.equal((await intel.result).complete, true);
  const older = start(place(), { platform: "darwin", arch: "x64", osRelease: "22.5.0" });
  await assert.rejects(older.result, /macOS 13\.5 or newer/);
});

test("takes over the lock of a process that is gone, or one not touched for long", async () => {
  const dead = spawnSync(process.execPath, ["-e", ""]).pid;
  for (const [owner, age] of [[String(dead), 0], ["junk", 0], [String(process.ppid), 3600]]) {
    const at = place();
    const path = join(at.home, "runtime", "setup.lock");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, owner);
    const then = new Date(Date.now() - age * 1000);
    utimesSync(path, then, then);
    assert.equal((await start(at).result).complete, true);
    assert.ok(!existsSync(path));
  }
});

test("waits while another run holds the lock", async () => {
  const at = place();
  const path = join(at.home, "runtime", "setup.lock");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, String(process.ppid));
  let waited = 0;
  const run = start(at, {
    sleep: async () => {
      if (++waited === 3) rmSync(path);
    },
  });
  assert.equal((await run.result).complete, true);
  assert.equal(waited, 3);
  assert.deepEqual(run.stages, ["python", "python", "packages", "checking", "done"]);
});

test("tidy keeps the named environment only, and nothing goes without it", async () => {
  const at = place();
  const { name } = await start(at).result;
  const runtime = join(at.home, "runtime");
  for (const other of ["venv-0123456789abcdef", "cache-venv-0123456789abcdef", "python"]) {
    mkdirSync(join(runtime, other), { recursive: true });
  }
  await tidy(at.home, "venv-ffffffffffffffff");
  assert.equal(readdirSync(runtime).length, 4);
  await assert.rejects(tidy(at.home, "python"), /not the name/);
  await tidy(at.home, name);
  assert.deepEqual(readdirSync(runtime).sort(), ["python", name].sort());
});

test("run as a program it prints JSON lines and exits with 1 on failure", () => {
  const at = place();
  rmSync(join(at.payload, "bin", "uv"));
  mkdirSync(join(at.payload, "scripts"));
  copyFileSync(join(here, "setup.mjs"), join(at.payload, "scripts", "setup.mjs"));
  const program = (args, env) =>
    spawnSync(process.execPath, [join(at.payload, "scripts", "setup.mjs"), ...args], {
      env: { ...process.env, ...env },
      encoding: "utf8",
    });

  const failed = program([], { INSA_HOME: at.home });
  assert.equal(failed.status, 1);
  const last = JSON.parse(failed.stdout.trim().split("\n").pop());
  assert.equal(last.stage, "failed");
  assert.ok(last.message && last.hint);

  const named = program(["--name"], { INSA_HOME: at.home });
  assert.equal(named.status, 0);
  assert.equal(named.stdout.trim(), environment(at.home, at.payload).name);

  const unset = program(["--plain"], { INSA_HOME: "" });
  assert.equal(unset.status, 1);
  assert.match(unset.stdout, /^INSA_HOME is not set\. /);
});
