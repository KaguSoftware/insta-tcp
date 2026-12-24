// The one window: the start page first, then the app.
import { BrowserWindow, Menu, screen, shell } from "electron";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { MIN, restoreBounds } from "./bounds.mjs";
import { appOrigin, externalUrl, isApp, openPath } from "./guards.mjs";

export const START_DIR = fileURLToPath(new URL("./start", import.meta.url));
export const PARTITION = "persist:insa";

const THEMES = {
  dark: { ground: "#121211", text: "#cfcdc4" },
  light: { ground: "#f7f7f5", text: "#1f1f1d" },
};
// A click or key this recent means the person asked for the link to open.
const CLICK_MS = 1000;

export function createWindow({ settings, devTools, hidden, context, onClose, onShown, onFailed }) {
  const theme = () => THEMES[settings.get("theme")];
  const displays = () => {
    const main = screen.getPrimaryDisplay();
    return [main, ...screen.getAllDisplays().filter((display) => display.id !== main.id)].map((d) => d.workArea);
  };
  const mac = process.platform === "darwin";

  const win = new BrowserWindow({
    ...restoreBounds(settings.get("bounds"), displays()),
    minWidth: MIN.width,
    minHeight: MIN.height,
    show: false,
    title: "insa-url",
    backgroundColor: theme().ground,
    titleBarStyle: mac ? "hiddenInset" : "hidden",
    ...(!mac && { titleBarOverlay: { color: theme().ground, symbolColor: theme().text, height: 36 } }),
    webPreferences: {
      preload: fileURLToPath(new URL("./preload.cjs", import.meta.url)),
      partition: PARTITION,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
      devTools,
    },
  });
  const contents = win.webContents;

  // ---- showing

  let wanted = !hidden;
  let maximize = settings.get("maximized");
  let painted = false;
  function show() {
    wanted = true;
    if (win.isDestroyed() || !painted) return;
    if (win.isMinimized()) win.restore();
    // Maximising shows the window on Windows, so it waits for the first real show.
    if (maximize) {
      maximize = false;
      win.maximize();
    }
    win.show();
    win.focus();
  }
  win.once("ready-to-show", () => {
    painted = true;
    if (wanted) show();
  });

  let saving;
  const save = () => {
    clearTimeout(saving);
    if (win.isDestroyed() || win.isMinimized()) return;
    settings.set({ bounds: win.getNormalBounds(), maximized: maximize || win.isMaximized() });
  };
  const later = () => {
    clearTimeout(saving);
    saving = setTimeout(save, 500);
  };
  for (const event of ["resize", "move", "maximize", "unmaximize"]) win.on(event, later);
  win.on("close", (event) => {
    save();
    onClose(event);
  });

  // ---- what is on screen

  let start = { message: "Starting insa-url" };
  let pending = null; // where to go once the app is shown
  let loading = null; // which of the two is on screen or on its way there
  const onApp = () => isApp(contents.getURL(), context().port);
  const load = (promise) => promise.catch(() => {}); // did-fail-load says what matters

  function showStart(state) {
    start = state;
    // While it is still loading this is lost, and the page asks for it when it is there.
    if (loading === "start") return contents.send("insa:start-state", start);
    loading = "start";
    // Come back to the same place afterwards.
    if (onApp()) pending = new URL(contents.getURL()).pathname;
    load(win.loadFile(join(START_DIR, "start.html"), { query: { theme: settings.get("theme") } }));
  }

  function showApp() {
    const path = openPath(pending ?? "/");
    pending = null;
    loading = "app";
    load(win.loadURL(appOrigin(context().port) + path));
  }

  /** Asks the page to go somewhere, or remembers it until there is a page. */
  function open(path) {
    if (onApp()) contents.send("insa:open", openPath(path));
    else pending = path;
  }

  contents.on("did-finish-load", () => {
    if (onApp()) onShown();
  });
  contents.on("did-fail-load", (_, code, description, url, isMainFrame) => {
    // -3 is a load that another one replaced.
    if (isMainFrame && code !== -3 && isApp(url, context().port)) onFailed(`${description} (${code})`);
  });
  let reloaded = 0;
  contents.on("render-process-gone", (_, details) => {
    if (details.reason === "clean-exit" || Date.now() - reloaded < 60_000) return;
    reloaded = Date.now();
    contents.reload();
  });

  // ---- staying in the app

  let touched = 0;
  contents.on("input-event", (_, input) => {
    if (["mouseDown", "mouseUp", "rawKeyDown", "keyDown", "gestureTap"].includes(input.type)) touched = Date.now();
  });
  const outside = (url) => {
    const link = externalUrl(url);
    if (link && Date.now() - touched < CLICK_MS) shell.openExternal(link);
  };
  const stay = (event) => {
    if (isApp(event.url, context().port)) return;
    event.preventDefault();
    if (event.isMainFrame) outside(event.url);
  };
  contents.on("will-navigate", stay);
  contents.on("will-redirect", stay);
  contents.on("will-frame-navigate", (event) => {
    if (!event.isMainFrame && !isApp(event.url, context().port)) event.preventDefault();
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    outside(url);
    return { action: "deny" };
  });

  // ---- what a browser would offer

  contents.on("context-menu", (_, params) => {
    const items = params.isEditable
      ? [{ role: "cut" }, { role: "copy" }, { role: "paste" }, { type: "separator" }, { role: "selectAll" }]
      : params.selectionText.trim()
        ? [{ role: "copy" }, { role: "selectAll" }]
        : null;
    if (items) Menu.buildFromTemplate(items).popup({ window: win });
  });

  // Windows has no menu bar, which is where zooming comes from elsewhere.
  if (!mac) {
    contents.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown" || !input.control || input.alt || input.meta) return;
      const step = { "+": 0.5, "=": 0.5, "-": -0.5, _: -0.5 }[input.key];
      if (step) contents.setZoomLevel(Math.min(5, Math.max(-3, contents.getZoomLevel() + step)));
      else if (input.key === "0") contents.setZoomLevel(0);
      else return;
      event.preventDefault();
    });
  }

  showStart(start);

  return {
    win,
    show,
    open,
    showStart,
    showApp,
    startState: () => start,
    setTheme(name) {
      if (win.isDestroyed()) return;
      settings.set({ theme: name });
      win.setBackgroundColor(theme().ground);
      if (!mac) win.setTitleBarOverlay({ color: theme().ground, symbolColor: theme().text, height: 36 });
    },
  };
}
