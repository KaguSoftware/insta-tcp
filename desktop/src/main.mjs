// The desktop app: one window on the page that scripts/run.mjs serves (CONTRACT.md,
// "Desktop app"). Note that app.whenReady() must not be awaited at the top level here:
// Electron waits for this module first, and would wait for ever.
import { Notification, app, clipboard, ipcMain } from "electron";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { createBackend } from "./backend.mjs";
import { copyFiles } from "./clipboard.mjs";
import { watchCopies } from "./copied.mjs";
import { slideFiles } from "./slides.mjs";
import { watchEvents } from "./events.mjs";
import { prepareEnvironment } from "./firstrun.mjs";
import { isApp } from "./guards.mjs";
import { APP_ID, APP_NAME, markShortcut, opensAtLogin, setOpenAtLogin, startedHidden } from "./integration.mjs";
import { createLog } from "./log.mjs";
import { setApplicationMenu } from "./menu.mjs";
import { createTracker } from "./notify.mjs";
import { layout, runnerEnv, windowsPython } from "./paths.mjs";
import { choosePorts, isFree } from "./ports.mjs";
import { createSession } from "./session.mjs";
import { createSettings } from "./settings.mjs";
import { createTray } from "./tray.mjs";
import { createWindow } from "./window.mjs";

// How long after a delete the pictures of it may still be kept: the undo window and more.
const PURGE_MS = 35_000;

const repo = fileURLToPath(new URL("../..", import.meta.url)).replace(/[\\/]$/, "");
const places = layout({
  platform: process.platform,
  packaged: app.isPackaged,
  execPath: process.execPath,
  resourcesPath: process.resourcesPath,
  appData: app.getPath("appData"),
  repo,
  env: process.env,
});
const asset = (name) => fileURLToPath(new URL(`../assets/${name}`, import.meta.url));

app.setName(APP_NAME);
mkdirSync(places.shell, { recursive: true });
app.setPath("userData", places.shell);
app.setPath("sessionData", places.shell);
app.setAppUserModelId(APP_ID);
// The servers listen on 127.0.0.1 only, so localhost must never mean ::1, where another
// program could be waiting. And nothing this window loads may go through a proxy.
app.commandLine.appendSwitch("host-resolver-rules", "MAP localhost 127.0.0.1");
app.commandLine.appendSwitch("no-proxy-server");

if (app.requestSingleInstanceLock()) boot();
// Not quit(), which would first set up a browser on files the running app holds.
else app.exit(0);

function boot() {
  const log = createLog(join(places.shell, "app.log"));
  const pidFile = join(places.shell, "app.pid");
  const settings = createSettings(join(places.shell, "settings.json"));
  const version = app.isPackaged ? app.getVersion() : JSON.parse(readFileSync(join(repo, "package.json"), "utf8")).version;
  const hidden = startedHidden();

  let view = null;
  let tray = null;
  let ses = null;
  let backend = null;
  let setup = null;
  let python = null;
  let running = { port: null, key: null }; // of the runner that is up
  let closeEvents = null;
  let purge = null;
  let tracker = createTracker();
  let copies = null; // the watch on the clipboard
  let quitting = false;
  let stopped = false;
  let shown = false;
  const notices = new Set(); // kept, or a click on one is lost

  writeFileSync(pidFile, String(process.pid));
  log(`insa-url ${version} starting (process ${process.pid})`);

  app.on("second-instance", (_, argv) => {
    if (!argv.includes("--hidden")) view?.show();
  });
  app.on("activate", () => view?.show());
  // Closing the window is decided there; the app stays until it is told to quit.
  app.on("window-all-closed", () => {});
  process.on("SIGTERM", () => app.quit());

  app.on("before-quit", (event) => {
    if (stopped) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    log("Quitting.");
    view?.win.hide();
    copies?.stop();
    setup?.kill();
    closeEvents?.();
    Promise.resolve(backend?.stop()).finally(() => {
      stopped = true;
      app.quit();
    });
  });
  app.on("will-quit", () => {
    tray?.destroy();
    rmSync(pidFile, { force: true });
  });

  function notify(title, body, click) {
    if (!Notification.isSupported()) return log("Notifications are not available.");
    log(`Notifying: ${title}`);
    if (!settings.get("notifications")) return;
    const notice = new Notification({ title, body });
    notices.add(notice);
    const done = () => notices.delete(notice);
    notice.on("click", () => {
      done();
      click?.();
    });
    notice.on("close", done);
    notice.show();
  }

  function onClose(event) {
    if (quitting) return;
    event.preventDefault();
    if (!settings.get("closeToTray")) return app.quit();
    // Hiding a full screen window on a Mac leaves an empty black screen behind.
    if (process.platform === "darwin" && view.win.isFullScreen()) {
      view.win.once("leave-full-screen", () => view.win.hide());
      view.win.setFullScreen(false);
    } else view.win.hide();
    if (settings.get("toldAboutTray")) return;
    settings.set({ toldAboutTray: true });
    const where = process.platform === "darwin" ? "in the menu bar" : "in the tray, next to the clock";
    notify("insa-url is still running", `You find it ${where}. You can quit it there.`, () => view.show());
  }

  function onEvent(name, data) {
    if (name === "removed") {
      clearTimeout(purge);
      purge = setTimeout(() => ses.clearCache(), PURGE_MS);
    }
    for (const notice of tracker.take(name, data)) {
      if (view.win.isFocused()) continue;
      notify(notice.title, notice.body, () => {
        view.show();
        view.open(`/t/${notice.jobId}`);
      });
    }
    view.win.setProgressBar(tracker.progress());
    tray?.setToolTip(tracker.tooltip());
  }

  function leaveApp(state) {
    running = { port: null, key: null };
    closeEvents?.();
    closeEvents = null;
    view.win.setProgressBar(-1);
    tray?.setToolTip("insa-url");
    view.showStart(state);
  }

  const failure = (message, hint = "Try again. If it keeps happening, restart your computer.") =>
    leaveApp({ message, hint, failed: true });

  function spawnRunner({ ports, key }) {
    log.hide(key);
    settings.set({ ports });
    const env = runnerEnv({
      env: process.env,
      home: places.home,
      shell: places.shell,
      python,
      ports,
      key,
      appPath: places.appPath,
      platform: process.platform,
    });
    const child = spawn(process.execPath, [places.runner, "app"], {
      cwd: places.root,
      env,
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      windowsHide: true,
    });
    for (const stream of [child.stdout, child.stderr]) {
      let rest = "";
      stream.setEncoding("utf8").on("data", (text) => {
        const lines = (rest + text).split("\n");
        rest = lines.pop();
        lines.forEach((line) => log(line.trimEnd()));
      });
    }
    return child;
  }

  const killTree = (pid) => {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true });
    } else {
      // The runner's own helper ends what it had started.
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }
  };

  function createRunner() {
    let remembered = settings.get("ports");
    return createBackend({
      spawnRunner,
      killTree,
      log,
      makeKey: () => randomBytes(32).toString("hex"),
      choosePorts: async (fresh) => {
        const ports = await choosePorts(fresh ? null : remembered, { free: isFree });
        remembered = ports;
        return ports;
      },
      on: {
        starting: () => leaveApp({ message: shown ? "Restarting insa-url" : "Starting insa-url" }),
        web({ port, key }) {
          running = { port, key };
          shown = true;
          view.showApp();
          closeEvents = watchEvents({ port, key, take: onEvent });
        },
        ready: () => log("Ready."),
        failed: (message) => failure(message),
        quit: () => app.quit(), // an update is about to install
      },
    });
  }

  /** Everything that has to be there before the runner can be started. */
  async function prepare() {
    if (!existsSync(places.runner)) return failure("A part of insa-url is missing.", "Install insa-url again.");
    if (app.isPackaged && process.platform === "win32") {
      python = windowsPython(places.home, places.root, (path) => readFileSync(path, "utf8"));
      if (!python || !existsSync(python)) {
        return failure("Setup did not finish.", "Run the insa-url setup file again.");
      }
    } else if (app.isPackaged) {
      view.showStart({ message: "Starting insa-url" });
      setup = prepareEnvironment({ home: places.home, root: places.root, log, onStep: (step) => view.showStart(step) });
      const found = await setup.result;
      setup = null;
      if (quitting) return;
      if (found.failed) return failure(found.failed.message, found.failed.hint);
      python = found.python;
    }
    backend = createRunner();
    await backend.start();
  }

  let preparing = false;
  async function begin() {
    if (preparing || quitting) return;
    preparing = true;
    try {
      if (backend) {
        view.showStart({ message: "Starting insa-url" });
        await backend.retry();
      } else await prepare();
    } finally {
      preparing = false;
    }
  }

  /** Only the main frame of the given page may ask. */
  const from = (event, allowed) => {
    const frame = event.senderFrame;
    return !!frame && frame === view?.win.webContents.mainFrame && allowed(frame.url);
  };
  const fromApp = (event) => from(event, (url) => isApp(url, running.port));
  const fromStart = (event) => from(event, (url) => url.startsWith("file:"));

  const current = () => ({
    closeToTray: settings.get("closeToTray"),
    openAtLogin: opensAtLogin(settings.get("openAtLogin")),
    offerLinks: settings.get("offerLinks"),
  });

  ipcMain.handle("insa:settings", (event) => (fromApp(event) ? current() : null));
  ipcMain.handle("insa:set-settings", (event, next) => {
    if (!fromApp(event)) return null;
    if (typeof next?.closeToTray === "boolean") settings.set({ closeToTray: next.closeToTray });
    if (typeof next?.openAtLogin === "boolean") {
      settings.set({ openAtLogin: next.openAtLogin });
      setOpenAtLogin(next.openAtLogin);
    }
    if (typeof next?.offerLinks === "boolean") {
      settings.set({ offerLinks: next.offerLinks });
      copies?.tick(true);
    }
    return current();
  });
  ipcMain.handle("insa:copy-slides", (event, id) => (fromApp(event) ? copyFiles(slideFiles(places.home, id)) : false));
  ipcMain.on("insa:theme", (event, theme) => {
    if (fromApp(event) && (theme === "dark" || theme === "light")) view.setTheme(theme);
  });
  ipcMain.handle("insa:start-state", (event) => (fromStart(event) ? view.startState() : null));
  ipcMain.on("insa:retry", (event) => {
    if (fromStart(event) && view.startState().failed) begin();
  });

  app.whenReady().then(async () => {
    setApplicationMenu();
    ses = createSession(() => running);
    // Pages and pictures of another version must not be reused.
    if (settings.get("version") !== version) {
      await ses.clearCache();
      settings.set({ version });
    }
    view = createWindow({
      settings,
      devTools: !app.isPackaged,
      hidden,
      context: () => running,
      onClose,
      onShown: () => log(`Page shown ${Math.round(process.uptime() * 1000)} ms after the start.`),
      onFailed: (why) => {
        log(`The page did not load: ${why}`);
        failure("The page could not be shown.");
      },
    });
    // Windows is shutting down or signing out: nothing may hold that up.
    view.win.on("session-end", () => {
      quitting = true;
      stopped = true;
      copies?.stop();
      backend?.stop();
      rmSync(pidFile, { force: true });
    });
    const icon =
      process.platform === "darwin"
        ? asset("trayTemplate.png")
        : app.isPackaged
          ? asset("tray.ico")
          : join(repo, "packaging", "icons", "insa-url.ico");
    tray = createTray({
      icon,
      open: () => view.show(),
      newTranscript: () => {
        view.show();
        view.open("/new");
      },
      quit: () => app.quit(),
    });
    markShortcut(places.home, log);
    copies = watchCopies({
      read: () => clipboard.readText(),
      enabled: () => settings.get("offerLinks") && !quitting,
      focused: () => view.win.isFocused(),
      offer: ({ url, from }) =>
        notify(`${from} link copied`, "Click to transcribe it.", () => {
          view.show();
          view.open(`/new?link=${encodeURIComponent(url)}`);
        }),
    });
    view.win.on("blur", () => copies.seen());
    copies.start();
    await begin();
  });
}
