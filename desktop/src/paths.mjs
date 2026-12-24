// Where everything is, for each way the app can be run (CONTRACT.md, "Desktop app").
import { posix, win32 } from "node:path";

/**
 * `root` holds web, scripts and worker; `home` is INSA_HOME. Unpackaged, both are the
 * checkout unless INSA_HOME says otherwise.
 */
export function layout({ platform, packaged, execPath, resourcesPath, appData, repo, env }) {
  const path = platform === "win32" ? win32 : posix;
  let root = repo;
  let home = env.INSA_HOME || repo;
  let appPath = null;
  if (packaged && platform === "win32") {
    root = path.dirname(execPath);
    home = path.dirname(root);
  } else if (packaged) {
    root = path.join(resourcesPath, "payload");
    home = path.join(appData, "insa-url");
    // X.app/Contents/MacOS/insa-url
    if (platform === "darwin") appPath = path.dirname(path.dirname(path.dirname(execPath)));
  }
  return { root, home, shell: path.join(home, "shell"), runner: path.join(root, "scripts", "run.mjs"), appPath };
}

/** The interpreter of a Windows install, which its setup file made. Null when unfinished. */
export function windowsPython(home, root, read) {
  let name;
  try {
    name = read(win32.join(root, "venv.txt")).replace(/^\uFEFF/, "").trim();
  } catch {
    return null;
  }
  return /^[\w.-]+$/.test(name) ? win32.join(home, "runtime", name, "Scripts", "python.exe") : null;
}

// Names that would change how the runner or Python behave, whoever set them.
const DROPPED = /^(ELECTRON_.*|NODE_OPTIONS|INSA_PYTHON|INSA_APP_PATH|PYTHONPATH|PYTHONHOME)$/i;

/** The environment of `run.mjs app`. */
export function runnerEnv({ env, home, shell, python, ports, key, appPath, platform }) {
  const path = platform === "win32" ? win32 : posix;
  return {
    ...Object.fromEntries(Object.entries(env).filter(([name]) => !DROPPED.test(name))),
    // This app's own program, run as Node.js.
    ELECTRON_RUN_AS_NODE: "1",
    INSA_HOME: home,
    INSA_APP_PORT: String(ports.web),
    INSA_WORKER_PORT: String(ports.worker),
    INSA_APP_KEY: key,
    NODE_COMPILE_CACHE: path.join(shell, "compile-cache"),
    ...(python && { INSA_PYTHON: python }),
    ...(appPath && { INSA_APP_PATH: appPath }),
  };
}
