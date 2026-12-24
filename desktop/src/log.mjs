// shell/app.log: what the runner and the shell say. Kept small, and never with the key.
import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { dirname } from "node:path";

export function createLog(file, { limit = 2 ** 20 } = {}) {
  const secrets = new Set();
  let size = 0;
  try {
    mkdirSync(dirname(file), { recursive: true });
    size = statSync(file).size;
  } catch {}

  function write(line) {
    let text = String(line);
    for (const secret of secrets) text = text.replaceAll(secret, "***");
    const entry = `${new Date().toISOString()} ${text}\n`;
    try {
      if (size + entry.length > limit) {
        renameSync(file, `${file}.1`);
        size = 0;
      }
      appendFileSync(file, entry);
      size += Buffer.byteLength(entry);
    } catch {} // A full disk must not stop the app.
  }
  write.hide = (secret) => secrets.add(secret);
  return write;
}
