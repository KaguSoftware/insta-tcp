// The Mac's Python environment, made on first launch by scripts/setup.mjs, which also
// says where it is. Windows has it from the installer.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

const STEPS = { python: 1, packages: 2, checking: 3, done: 4 };

/**
 * Resolves with `{ python }` or `{ failed: { message, hint } }`. `kill` ends a setup
 * that is running.
 */
export function prepareEnvironment({ home, root, onStep, log }) {
  let child = null;
  const result = (async () => {
    const script = join(root, "scripts", "setup.mjs");
    const { environment } = await import(pathToFileURL(script).href);
    const found = await environment(home, root);
    if (found.complete) return { python: found.python };

    onStep({ message: "Setting up insa-url. This happens once.", step: 0 });
    let failed = null;
    const code = await new Promise((done) => {
      child = spawn(process.execPath, [script], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", INSA_HOME: home },
        stdio: ["ignore", "pipe", "pipe"],
        detached: true, // a group of its own, so uv goes with it
      });
      createInterface({ input: child.stdout }).on("line", (line) => {
        log(`setup | ${line}`);
        let told;
        try {
          told = JSON.parse(line);
        } catch {
          return;
        }
        if (told.stage === "failed") failed = { message: told.message, hint: told.hint };
        else if (told.stage in STEPS) onStep({ message: told.message, step: STEPS[told.stage] });
      });
      createInterface({ input: child.stderr }).on("line", (line) => log(`setup | ${line}`));
      child.on("error", (error) => {
        log(`setup | ${error.message}`);
        done(1);
      });
      child.on("close", done);
    });
    child = null;
    if (code === 0) return { python: (await environment(home, root)).python };
    return { failed: failed ?? { message: "insa-url could not be set up.", hint: "Try again." } };
  })().catch((error) => {
    log(error.stack ?? String(error));
    return { failed: { message: "insa-url could not be set up.", hint: "Download it again and replace this copy." } };
  });

  return {
    result,
    kill() {
      if (!child?.pid) return;
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {}
    },
  };
}
