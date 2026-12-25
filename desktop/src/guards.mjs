// What the window may load, ask for and be told. Kept free of Electron so it is tested.
import { fileURLToPath } from "node:url";
import { resolve, sep } from "node:path";

/** localhost rather than 127.0.0.1: the page keeps its settings by this name. */
export const appOrigin = (port) => `http://localhost:${port}`;

const parse = (url) => {
  try {
    return new URL(url);
  } catch {
    return null;
  }
};

export function isApp(url, port) {
  const at = parse(url);
  return !!at && !!port && at.origin === appOrigin(port) && !at.username && !at.password && at.protocol === "http:";
}

/** A file of the local start page, and nothing else on the disk. */
export function isStartFile(url, startDir) {
  const at = parse(url);
  if (at?.protocol !== "file:" || at.host) return false;
  try {
    return resolve(fileURLToPath(at)).startsWith(resolve(startDir) + sep);
  } catch {
    return false;
  }
}

/** Whether a request may leave the window at all. */
export function requestAllowed(url, { port, startDir }) {
  const at = parse(url);
  if (!at) return false;
  if (at.protocol === "devtools:" || at.protocol === "data:") return true;
  if (at.protocol === "blob:") return isApp(at.pathname, port);
  return isApp(url, port) || isStartFile(url, startDir);
}

/** The request headers with the app's key on the app's own address, and nowhere else. */
export function withKey(headers, url, { port, key }) {
  const out = Object.fromEntries(Object.entries(headers).filter(([name]) => name.toLowerCase() !== "x-insa-key"));
  if (key && isApp(url, port)) out["X-Insa-Key"] = key;
  return out;
}

/** A link for the user's own browser: https only, and nothing hidden in it. */
export function externalUrl(url) {
  const at = parse(url);
  if (!at || at.protocol !== "https:" || at.username || at.password || at.href.length > 2048) return null;
  return at.href;
}

const PERMISSIONS = ["clipboard-read", "clipboard-sanitized-write"];

export const permissionAllowed = (permission, url, isMainFrame, port) =>
  PERMISSIONS.includes(permission) && isMainFrame === true && isApp(url, port);

/** A page of the app: what the shell asks for, or where it was before a restart. */
export const openPath = (path) =>
  // The one query there is: a link to add, encoded as by encodeURIComponent.
  /^\/(new(\?link=[A-Za-z0-9_.~!*'()%-]{1,6000})?|history|unsorted|highlights|[tf]\/[A-Za-z0-9_-]+)?$/.test(path) ? path : "/";

/** A suggested download name that cannot name a folder or a device. */
export function fileName(name) {
  const plain = String(name).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/^[.\s]+|[.\s]+$/g, "").slice(-180);
  if (!plain) return "transcript";
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(plain) ? `_${plain}` : plain;
}
