// Builds what every installer ships: the app, ready to run, from a copy of the repository.
//   node packaging/shared/payload.mjs <output folder>
// Needs node and pnpm. Nothing inside web/ or worker/ is touched. Node.js itself and its
// licences are not here: they come with the Electron shell that each installer adds.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, relative, resolve } from "node:path";

import { repo, scrub } from "./scrub.mjs";

const shared = join(repo, "packaging", "shared");

const [outArgument] = process.argv.slice(2);
if (!outArgument) throw new Error("Usage: node payload.mjs <output folder>");
const out = resolve(outArgument);

const stage = join(out, "stage");
const stageWeb = join(stage, "web");
const payload = join(out, "payload");
const env = { ...process.env, NEXT_TELEMETRY_DISABLED: "1", CI: "true" };

function run(command, args, cwd, shell = false) {
  const result = shell
    ? spawnSync([command, ...args].join(" "), { cwd, env, stdio: "inherit", shell })
    : spawnSync(command, args, { cwd, env, stdio: "inherit" });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed`);
}

// pnpm is a .cmd file on Windows, which only a shell can run. The arguments are fixed words.
const pnpm = (args) =>
  run("pnpm", [...args, "--config.node-linker=hoisted"], stageWeb, process.platform === "win32");

/** Copies a folder without the files that `skip` names. */
const copy = (from, to, skip = () => false) =>
  cpSync(from, to, { recursive: true, filter: (source) => !skip(basename(source)) });

rmSync(stage, { recursive: true, force: true });
rmSync(payload, { recursive: true, force: true });
mkdirSync(payload, { recursive: true });

// --- the web app, built away from the repository ---------------------------------------
const generated = new Set(["node_modules", ".next", "tsconfig.tsbuildinfo", "next-env.d.ts"]);
copy(join(repo, "web"), stageWeb, (name) => generated.has(name));
copy(join(repo, "scripts"), join(payload, "scripts"), (name) => name.endsWith(".test.mjs"));
copy(join(repo, "worker", "app"), join(payload, "worker", "app"), (name) => name === "__pycache__");
for (const name of ["pyproject.toml", "uv.lock"]) {
  cpSync(join(repo, "worker", name), join(payload, "worker", name));
}

pnpm(["install", "--frozen-lockfile", "--prefer-offline"]);
const next = join(stageWeb, "node_modules", "next", "dist", "bin", "next");
run(process.execPath, [next, "build"], stageWeb);

// Next would need its compiler again at run time to read a TypeScript config, and that
// is a large binary for one system only. Plain JavaScript needs nothing.
const typescript = createRequire(join(stageWeb, "package.json"))("typescript");
const config = readFileSync(join(stageWeb, "next.config.ts"), "utf8");
const { outputText } = typescript.transpileModule(config, {
  compilerOptions: { module: typescript.ModuleKind.ESNext, target: typescript.ScriptTarget.ES2022 },
});

// Runtime packages only: what package.json depends on, and what those depend on.
// Optional dependencies are left out, which drops the native compiler and image
// libraries, so the same payload works on Windows and on both kinds of Mac.
const modules = join(stageWeb, "node_modules");
const readPackage = (folder) => JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));

/** Where Node would find `name` when asked from `folder`, staying inside the stage. */
function locate(name, folder) {
  for (let at = folder; at.startsWith(stageWeb); at = dirname(at)) {
    const candidate = join(at, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return candidate;
  }
  return null;
}

const needed = new Set();
function need(folder) {
  const { dependencies = {}, peerDependencies = {}, peerDependenciesMeta = {} } = readPackage(folder);
  const peers = Object.keys(peerDependencies).filter((name) => !peerDependenciesMeta[name]?.optional);
  for (const name of [...Object.keys(dependencies), ...peers]) {
    const found = locate(name, folder);
    if (!found) throw new Error(`${name}, needed by ${basename(folder)}, is not installed`);
    if (needed.has(found)) continue;
    needed.add(found);
    need(found);
  }
}
need(stageWeb);

const web = join(payload, "web");
const buildOnly = new Set(["cache", "trace", "trace-build", "diagnostics", "types"]);
copy(join(stageWeb, ".next"), join(web, ".next"), (name) => buildOnly.has(name) || name.endsWith(".map"));
for (const folder of needed) {
  // Nested packages are listed on their own when something needs them.
  // Source maps and type declarations, over 100 MB of them, are for developers only.
  const skip = (name) => name === ".bin" || name === "node_modules" || /\.(map|d\.[cm]?ts)$/.test(name);
  copy(folder, join(web, relative(stageWeb, folder)), skip);
}
if (existsSync(join(stageWeb, "public"))) copy(join(stageWeb, "public"), join(web, "public"));
cpSync(join(stageWeb, "package.json"), join(web, "package.json"));
writeFileSync(join(web, "next.config.mjs"), outputText);

copy(join(shared, "licences"), join(payload, "licences"));
const { version } = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
writeFileSync(join(payload, "VERSION"), `${version}\n`);

// --- nothing from this computer may travel with it --------------------------------------
const leaks = scrub(payload, [stageWeb, stage]);
if (leaks.length) console.log(`Removed paths of this computer from ${leaks.length} file(s).`);
rmSync(stage, { recursive: true, force: true });
console.log(`Payload ready: ${payload}`);
