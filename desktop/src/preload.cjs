// What the page is offered (CONTRACT.md, "Desktop app"). CommonJS, as a sandboxed preload
// must be. Every call is checked again by the main process.
const { contextBridge, ipcRenderer } = require("electron");

const platform = process.platform === "darwin" ? "mac" : "win";

if (location.protocol === "file:") {
  // The local start page.
  contextBridge.exposeInMainWorld("insaStart", {
    state: () => ipcRenderer.invoke("insa:start-state"),
    onState: (take) => void ipcRenderer.on("insa:start-state", (_, state) => take(state)),
    retry: () => ipcRenderer.send("insa:retry"),
  });
} else {
  const listeners = new Set();
  let waiting = null; // asked for before the page was listening
  ipcRenderer.on("insa:open", (_, path) => {
    if (!listeners.size) waiting = path;
    for (const go of listeners) go(path);
  });

  contextBridge.exposeInMainWorld("insa", {
    platform,
    settings: () => ipcRenderer.invoke("insa:settings"),
    setSettings: (next) =>
      ipcRenderer.invoke("insa:set-settings", {
        closeToTray: next?.closeToTray,
        openAtLogin: next?.openAtLogin,
        offerLinks: next?.offerLinks,
      }),
    setTheme: (theme) => ipcRenderer.send("insa:theme", theme),
    copySlides: (id) => ipcRenderer.invoke("insa:copy-slides", id),
    onOpen(go) {
      listeners.add(go);
      if (waiting) {
        const path = waiting;
        waiting = null;
        queueMicrotask(() => listeners.has(go) && go(path));
      }
      return () => void listeners.delete(go);
    },
  });
}
