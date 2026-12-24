// Copies files the way Explorer and Finder do. Electron cannot, so the system's own tools
// do it. They are given the paths as data, never as part of the command.
import { execFile } from "node:child_process";
import { join } from "node:path";

const WINDOWS = "$ErrorActionPreference = 'Stop'; Set-Clipboard -LiteralPath ($env:INSA_FILES -split '\\n')";
const MAC = `function run(paths) {
  ObjC.import("AppKit");
  const board = $.NSPasteboard.generalPasteboard;
  const urls = $.NSMutableArray.alloc.init;
  for (const path of paths) urls.addObject($.NSURL.fileURLWithPath(path));
  board.clearContents;
  if (!board.writeObjects(urls)) throw new Error("macOS refused the files.");
  // macOS collects the files after this call. A program that is gone by then leaves only some.
  $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(1));
}`;

/** The program that copies these files, its arguments and what to add to its environment. */
export function copyCommand(paths, platform, env) {
  if (platform === "darwin") return { program: "/usr/bin/osascript", args: ["-l", "JavaScript", "-e", MAC, ...paths], extra: {} };
  return {
    program: join(env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    args: ["-NoProfile", "-NonInteractive", "-STA", "-Command", WINDOWS],
    extra: { INSA_FILES: paths.join("\n") },
  };
}

/** Resolves to whether the files are on the clipboard. */
export async function copyFiles(paths) {
  if (!paths.length) return false;
  const { program, args, extra } = copyCommand(paths, process.platform, process.env);
  return new Promise((done) => {
    execFile(program, args, { env: { ...process.env, ...extra }, windowsHide: true, timeout: 20_000 }, (error) => {
      if (error) console.error(`Could not copy the files: ${error.message}`);
      done(!error);
    });
  });
}
