// The picture files of a post, which the worker keeps in data/media/<id>.
import { readdirSync } from "node:fs";
import { join } from "node:path";

/** In the order of the post. Empty for anything that is not one of the app's ids. */
export function slideFiles(home, id) {
  if (typeof id !== "string" || !/^[0-9a-f]{32}$/.test(id)) return [];
  const folder = join(home, "data", "media", id);
  try {
    return readdirSync(folder)
      .map((name) => ({ name, number: Number(/^slide-(\d+)\.jpg$/.exec(name)?.[1]) }))
      .filter(({ number }) => number > 0)
      .sort((a, b) => a.number - b.number)
      .map(({ name }) => join(folder, name));
  } catch {
    return [];
  }
}

const escape = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The property list macOS keeps copied files in. */
export const filesPlist = (paths) =>
  `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><array>${paths.map((path) => `<string>${escape(path)}</string>`).join("")}</array></plist>`;
