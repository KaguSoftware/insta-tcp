// Everything the shell remembers, in shell/settings.json. It holds nothing that cannot
// be made again, so a damaged file is simply replaced.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const DEFAULTS = {
  closeToTray: true,
  openAtLogin: false,
  // A Mac may ask for permission when an app reads the clipboard by itself.
  offerLinks: process.platform !== "darwin",
  theme: "dark",
  bounds: null,
  maximized: false,
  ports: null,
  version: null,
  toldAboutTray: false,
  notifications: true, // no switch in the app: Windows and macOS have one. Tests turn it off.
};

export function createSettings(file) {
  let values = { ...DEFAULTS };
  try {
    const kept = JSON.parse(readFileSync(file, "utf8"));
    for (const [name, fallback] of Object.entries(DEFAULTS)) {
      const value = kept?.[name];
      if (fallback === null ? value !== undefined : typeof value === typeof fallback) values[name] = value;
    }
  } catch {}
  if (values.theme !== "light") values.theme = "dark";

  return {
    get: (name) => values[name],
    set(changes) {
      values = { ...values, ...changes };
      try {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(`${file}.tmp`, JSON.stringify(values));
        renameSync(`${file}.tmp`, file);
      } catch (error) {
        console.error(`Could not save the settings: ${error.message}`);
      }
    },
  };
}
