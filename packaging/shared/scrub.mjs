// Nothing from this computer may travel with an installer.
//   node packaging/shared/scrub.mjs <folder> [<other local path>...]
// fails when a file in the folder names one of them, the repository or the home folder.
// payload.mjs takes the same paths out of the text files it made itself.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Every way a path gets written down. */
const spellings = (path) => [path, path.replaceAll("\\", "/"), path.replaceAll("\\", "\\\\")];
const local = (paths) => [...new Set(paths.flatMap((path) => spellings(resolve(path))))];

function files(folder) {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

/** Replaces the paths in text files and returns the files that had one. */
export function scrub(folder, paths) {
  const values = local([...paths, repo, homedir()]);
  const changed = [];
  for (const path of files(folder)) {
    if (!/\.(js|mjs|cjs|json|html|rsc|body|meta|txt|css)$/.test(path)) continue;
    let text = readFileSync(path, "utf8");
    const found = values.filter((value) => text.includes(value));
    if (!found.length) continue;
    for (const value of found) text = text.replaceAll(value, ".");
    writeFileSync(path, text);
    changed.push(relative(folder, path));
  }
  return changed;
}

/**
 * The files that name one of the paths, whatever kind they are. For what may not be
 * rewritten, such as an asar archive, whose positions and checksums would break.
 */
export function leaks(folder, paths) {
  const values = local(paths).flatMap((value) => [Buffer.from(value), Buffer.from(value, "utf16le")]);
  return files(folder)
    .filter((path) => {
      const bytes = readFileSync(path);
      return values.some((value) => bytes.includes(value));
    })
    .map((path) => relative(folder, path));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [folder, ...others] = process.argv.slice(2);
  if (!folder) throw new Error("Usage: node scrub.mjs <folder> [<path>...]");
  const found = leaks(resolve(folder), [...others, repo, homedir()]);
  if (found.length) {
    console.error(`Paths of this computer are in:\n  ${found.join("\n  ")}`);
    process.exit(1);
  }
}
