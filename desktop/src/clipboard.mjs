// Copies files the way Explorer and Finder do, which Electron has no function for.
import { clipboard } from "electron";
import { execFile } from "node:child_process";
import { join } from "node:path";

import { filesPlist } from "./slides.mjs";

// The paths arrive as a variable, never as part of the command.
const COMMAND = "$ErrorActionPreference = 'Stop'; Set-Clipboard -LiteralPath ($env:INSA_FILES -split '\\n')";

/** Resolves to whether the files are on the clipboard. */
export async function copyFiles(paths) {
  if (!paths.length) return false;
  if (process.platform === "darwin") {
    clipboard.writeBuffer("NSFilenamesPboardType", Buffer.from(filesPlist(paths)));
    return true;
  }
  const shell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return new Promise((done) => {
    execFile(
      shell,
      ["-NoProfile", "-NonInteractive", "-STA", "-Command", COMMAND],
      { env: { ...process.env, INSA_FILES: paths.join("\n") }, windowsHide: true, timeout: 20_000 },
      (error) => {
        if (error) console.error(`Could not copy the files: ${error.message}`);
        done(!error);
      },
    );
  });
}
