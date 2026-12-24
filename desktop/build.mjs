// Makes the desktop shell of an installed copy. The installers put web, scripts, worker
// and bin beside it (Windows) or into Contents/Resources/payload (Mac).
//   node desktop/build.mjs <output folder> --platform win32|darwin --arch x64|arm64
// The Electron download is checked against the checksums in the locked electron package.
// On a Mac the result is not signed: that comes after the payload is in.
import { FuseV1Options, FuseVersion, flipFuses } from "@electron/fuses";
import { packager } from "@electron/packager";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktop = dirname(fileURLToPath(import.meta.url));
const repo = join(desktop, "..");
const require = createRequire(import.meta.url);

const [out, ...options] = process.argv.slice(2);
const option = (name) => options[options.indexOf(`--${name}`) + 1];
const platform = options.includes("--platform") ? option("platform") : null;
const arch = options.includes("--arch") ? option("arch") : null;
if (!out || !["win32", "darwin"].includes(platform) || !["x64", "arm64"].includes(arch)) {
  console.error("Usage: node desktop/build.mjs <output folder> --platform win32|darwin --arch x64|arm64");
  process.exit(1);
}

const { version } = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
const electronVersion = require("electron/package.json").version;

/** Keeps the English words of Chromium and removes the other languages. */
function trimLocales({ buildPath }) {
  const drop = (folder, pattern, keep) => {
    let names = [];
    try {
      names = readdirSync(folder);
    } catch {
      return;
    }
    for (const name of names) {
      if (pattern.test(name) && !keep.includes(name)) rmSync(join(folder, name), { recursive: true, force: true });
    }
  };
  if (platform === "win32") return drop(join(buildPath, "locales"), /\.pak$/, ["en-US.pak"]);
  const contents = join(buildPath, "Electron.app", "Contents");
  const framework = join(contents, "Frameworks", "Electron Framework.framework", "Versions", "A", "Resources");
  for (const folder of [framework, join(contents, "Resources")]) drop(folder, /\.lproj$/, ["en.lproj", "en_US.lproj"]);
}

// Only the shell's own files go into the app: no packages, no tests, no tools.
const stage = mkdtempSync(join(tmpdir(), "insa-shell-build-"));
let built;
try {
  cpSync(join(desktop, "src"), join(stage, "src"), { recursive: true });
  cpSync(join(desktop, "assets"), join(stage, "assets"), {
    recursive: true,
    filter: (source) => basename(source) !== "tray.py",
  });
  cpSync(join(repo, "packaging", "icons", "insa-url.ico"), join(stage, "assets", "tray.ico"));
  const manifest = { name: "insa-url", productName: "insa-url", version, type: "module", main: "src/main.mjs" };
  writeFileSync(join(stage, "package.json"), JSON.stringify(manifest, null, 2));

  mkdirSync(resolve(out), { recursive: true });
  [built] = await packager({
    dir: stage,
    out: resolve(out),
    overwrite: true,
    platform,
    arch,
    electronVersion,
    name: "insa-url",
    executableName: "insa-url",
    appVersion: version,
    appBundleId: "com.kagusoftware.insa-url",
    appCategoryType: "public.app-category.productivity",
    icon: join(repo, "packaging", "icons", "insa-url"),
    asar: true,
    prune: false,
    download: { checksums: require("electron/checksums.json") },
    afterExtract: [trimLocales],
    extendInfo: { LSMinimumSystemVersion: "13.5" },
    win32metadata: { CompanyName: "insa-url", FileDescription: "insa-url", ProductName: "insa-url" },
  });
} finally {
  rmSync(stage, { recursive: true, force: true });
}
if (!built) {
  console.error("Nothing was built. A Mac app can only be made where links can be created.");
  process.exit(1);
}

const app = join(built, "insa-url.app");
// The licences of Electron and Chromium travel with the app itself.
if (platform === "darwin") {
  for (const name of ["LICENSE", "LICENSES.chromium.html"]) cpSync(join(built, name), join(app, "Contents", "Resources", name));
}

await flipFuses(platform === "darwin" ? app : join(built, "insa-url.exe"), {
  version: FuseVersion.V1,
  [FuseV1Options.RunAsNode]: true, // the runner is this program, as Node.js
  [FuseV1Options.EnableCookieEncryption]: false, // it would ask for the Mac's keychain
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
});

console.log(built);
