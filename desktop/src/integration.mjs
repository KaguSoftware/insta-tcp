// What the system is told about the app: its Start menu shortcut and whether it opens at
// login. Only an installed copy touches either.
import { app, shell } from "electron";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

/** The folder the installer put the Start menu entry in, or null. */
function startMenu(home) {
  try {
    const record = readFileSync(join(home, "install.json"), "utf8").replace(/^\uFEFF/, "");
    return JSON.parse(record).startMenu || null;
  } catch {
    return null;
  }
}

// On Windows, Electron itself points the Start menu shortcut of this name at whatever
// program shows a notification. A development or test copy therefore has a name and an id
// of its own, or it would take over the installed app's shortcut.
function installed() {
  if (!app.isPackaged) return false;
  if (process.platform !== "win32") return true;
  const folder = startMenu(join(process.execPath, "..", ".."));
  const programs = join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs");
  return !!folder && resolve(folder).toLowerCase() === resolve(programs).toLowerCase();
}

const own = installed();
export const APP_NAME = own ? "insa-url" : "insa-url (development)";
export const APP_ID = own ? "com.kagusoftware.insa-url" : "com.kagusoftware.insa-url.development";

/** Windows shows notifications only for an app whose Start menu shortcut carries its id. */
export function markShortcut(home, log) {
  if (process.platform !== "win32" || !app.isPackaged) return;
  try {
    const folder = startMenu(home);
    if (!folder || !existsSync(folder)) return;
    const link = join(folder, "insa-url.lnk");
    const now = existsSync(link) ? shell.readShortcutLink(link) : null;
    if (now?.appUserModelId === APP_ID && now.target.toLowerCase() === process.execPath.toLowerCase()) return;
    const done = shell.writeShortcutLink(link, now ? "update" : "create", {
      target: process.execPath,
      args: "",
      appUserModelId: APP_ID,
      icon: process.execPath,
      iconIndex: 0,
    });
    if (!done) log("The Start menu shortcut could not be written.");
  } catch (error) {
    log(`The Start menu shortcut could not be checked: ${error.message}`);
  }
}

// Windows needs the same name, program and arguments to find the entry again.
const loginItem = () => ({ name: APP_NAME, path: process.execPath, args: ["--hidden"] });

export function setOpenAtLogin(openAtLogin) {
  if (!app.isPackaged) return; // It would register Electron itself.
  app.setLoginItemSettings({ ...loginItem(), openAtLogin });
}

/** The system's answer where there is one: the person can switch it off there too. */
export function opensAtLogin(remembered) {
  if (!app.isPackaged) return remembered;
  const found = app.getLoginItemSettings(loginItem());
  return process.platform === "win32" ? (found.executableWillLaunchAtLogin ?? found.openAtLogin) : found.openAtLogin;
}

/** Started by the system at login, when it should stay out of the way. */
export const startedHidden = () =>
  process.argv.includes("--hidden") ||
  (process.platform === "darwin" && app.getLoginItemSettings().wasOpenedAtLogin === true);
