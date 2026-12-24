// Everything that differs between Windows and macOS (and Linux) lives here. Each
// function takes the platform, and where it runs programs or signals processes,
// those too, so the tests can cover every system from any one of them.
import { execFile, spawnSync } from "node:child_process";
import { networkInterfaces, tmpdir } from "node:os";
import { posix, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";

// Hidden, or each command would flash a console window when run from the desktop app.
const run = (command, args) => spawnSync(command, args, { encoding: "utf8", windowsHide: true }).stdout ?? "";
// For the gateway, which must not stall its connections while a command runs.
const runLater = (command, args, timeout = 3000) =>
  new Promise((done) => execFile(command, args, { timeout, windowsHide: true }, (_, out) => done(String(out ?? ""))));

export const isWindows = (platform = process.platform) => platform === "win32";

/** The interpreter inside the worker's virtual environment. */
export function venvPython(worker, platform = process.platform) {
  return isWindows(platform)
    ? win32.join(worker, ".venv", "Scripts", "python.exe")
    : posix.join(worker, ".venv", "bin", "python");
}

/** A named pipe on Windows, a socket file elsewhere. */
export function socketPath(name, platform = process.platform, temp = tmpdir()) {
  if (isWindows(platform)) return `\\\\.\\pipe\\${name}`;
  const path = posix.join(temp, `${name}.sock`);
  // macOS cuts socket paths off at 104 bytes.
  return Buffer.byteLength(path) < 100 ? path : posix.join("/tmp", `${name}.sock`);
}

export function openCommand(url, platform = process.platform) {
  if (isWindows(platform)) return ["rundll32", ["url.dll,FileProtocolHandler", url]];
  return [platform === "darwin" ? "open" : "xdg-open", [url]];
}

/** pnpm and corepack are .cmd files on Windows, which only a shell can run. */
export const needsShell = (command, platform = process.platform) =>
  isWindows(platform) && (command === "pnpm" || command === "corepack");

/** What the window of a development copy is called while the app runs. */
export const windowTitle = "insa-url - close this window to stop it";

/**
 * Node arguments for a child that must not rename the window it shares with this process.
 * Next titles its server "next-server (v…)", which on Windows retitles the console, and
 * the window no longer says that closing it stops the app. Elsewhere a title only names
 * the process, so nothing is added.
 */
export const keepTitleArgs = (platform = process.platform) =>
  isWindows(platform) ? [`--require=${fileURLToPath(new URL("./keep-title.cjs", import.meta.url))}`] : [];

/** Elsewhere children get a process group of their own, so the group can be ended. */
export const ownGroup = (platform = process.platform) => !isWindows(platform);

export const stopSignals = (platform = process.platform) =>
  ["SIGINT", "SIGTERM", "SIGHUP", ...(isWindows(platform) ? ["SIGBREAK"] : [])];

/**
 * Asks a child and everything under it to finish. On Windows the console has already
 * told them on Ctrl+C; elsewhere they are in their own group and must be told.
 */
export function endTree(pid, { platform = process.platform, kill = process.kill.bind(process) } = {}) {
  if (isWindows(platform)) return;
  try {
    kill(-pid, "SIGTERM");
  } catch {}
}

/** Ends a child and everything under it. Only ever given processes started here. */
export function killTree(pid, { platform = process.platform, kill = process.kill.bind(process), exec = run } = {}) {
  if (isWindows(platform)) return void exec("taskkill", ["/pid", String(pid), "/T", "/F"]);
  try {
    kill(-pid, "SIGKILL");
  } catch {}
}

/** Who listens on a port, one description per program. Only looks. */
export function portOwner(number, { platform = process.platform, exec = run } = {}) {
  const found = isWindows(platform) ? windowsOwners(number, exec) : unixOwners(number, exec);
  return found
    .map(({ pid, name, command }) => `  ${name} (process ${pid})${command ? `\n  ${command.slice(0, 200)}` : ""}`)
    .join("\n");
}

function windowsOwners(number, exec) {
  const local = new RegExp(`^(127\\.0\\.0\\.1|0\\.0\\.0\\.0|\\[::1?\\]):${number}$`);
  const pids = new Set(
    exec("netstat", ["-ano"])
      .split("\n")
      .map((line) => line.trim().split(/\s+/))
      // A listening socket is the one with no remote end; the state column is translated.
      .filter((c) => c[0] === "TCP" && local.test(c[1]) && /^(0\.0\.0\.0|\[::\]):0$/.test(c[2]))
      .map((c) => c.at(-1)),
  );
  return [...pids].map((pid) => {
    const query = `$p = Get-CimInstance Win32_Process -Filter 'ProcessId=${Number(pid)}'; $p.Name; $p.CommandLine`;
    const [name, ...command] = exec("powershell", ["-NoProfile", "-Command", query]).trim().split(/\r?\n/);
    return { pid, name: name || "a program", command: command.join(" ") };
  });
}

function unixOwners(number, exec) {
  // -Fp prints one "p<pid>" line per process. /usr/sbin is not on every PATH.
  const args = ["-nP", `-iTCP:${number}`, "-sTCP:LISTEN", "-Fp"];
  const listing = exec("lsof", args) || exec("/usr/sbin/lsof", args);
  const pids = new Set(listing.split("\n").flatMap((line) => (/^p\d+$/.test(line) ? [line.slice(1)] : [])));
  return [...pids].map((pid) => {
    const command = exec("ps", ["-p", pid, "-o", "command="]).trim();
    const name = command.split(" ")[0].split("/").pop();
    return { pid, name: name || "a program", command };
  });
}

// Hyper-V, VirtualBox, VMware (two ranges) and Docker.
const VIRTUAL_MAC = /^(00:15:5d|0a:00:27|00:50:56|00:0c:29|02:42)/i;
// "vEthernet" with an external switch is the real network card, so veth alone is not enough.
const VIRTUAL_NAME =
  /wsl|default switch|docker|virtualbox|vmware|vmnet|vmenet|hyper-v|loopback|npcap|bridge|^veth(?!ernet)|^br-|^virbr|^awdl|^llw/i;

/**
 * What an IPv4 network interface is, or null when a phone should not be offered it:
 * only home network and Tailscale addresses, never virtual adapters.
 */
export function describeAddress(name, address, mac = "", platform = process.platform) {
  const [a, b] = address.split(".").map(Number);
  const shared = a === 100 && b >= 64 && b <= 127;
  // macOS calls every tunnel utunN, Tailscale's included; only its range tells them apart.
  const tunnel = platform === "darwin" && /^utun\d+$/.test(name);
  if (shared && (tunnel || /tailscale/i.test(name))) return { rank: 2, label: "Tailscale, also away from home" };
  const home = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  if (!home || tunnel || VIRTUAL_NAME.test(name) || VIRTUAL_MAC.test(mac)) return null;
  if (platform === "darwin" && /^en\d+$/.test(name)) {
    return { rank: name === "en0" ? 0 : 1, label: "Wi-Fi or wired network" };
  }
  if (/wi-?fi|wlan|wireless|^wl/i.test(name)) return { rank: 0, label: "Wi-Fi" };
  if (/^(ethernet|eth|en|vethernet)/i.test(name)) return { rank: 1, label: "Wired network" };
  return { rank: 3, label: `Other network (${name})` };
}

/** The default router on the interface that has this address, or null. */
async function router(address, name, platform, exec) {
  if (isWindows(platform)) {
    // Rows are "destination mask gateway interface metric"; only the headings are translated.
    const rows = (await exec("route", ["print", "-4", "0.0.0.0"])).split("\n").map((l) => l.trim().split(/\s+/));
    const row = rows.find((c) => c[0] === "0.0.0.0" && c[1] === "0.0.0.0" && c[3] === address);
    return row?.[2] ?? null;
  }
  if (platform === "darwin") {
    const rows = (await exec("netstat", ["-rn", "-f", "inet"])).split("\n").map((l) => l.trim().split(/\s+/));
    return rows.find((c) => c[0] === "default" && c[3] === name)?.[1] ?? null;
  }
  return /^default via (\S+)/m.exec(await exec("ip", ["-4", "route", "show", "default", "dev", name]))?.[1] ?? null;
}

/** The hardware address the neighbour table has for an IPv4 address, or null. */
async function hardwareAddress(ip, platform, exec) {
  const [command, args] = isWindows(platform)
    ? ["arp", ["-a", ip]]
    : platform === "darwin"
      ? ["arp", ["-n", ip]]
      : ["ip", ["neigh", "show", ip]];
  // macOS drops leading zeros: "a4:83:e7:1:2:3".
  const found = /(?:^|\s)((?:[0-9a-f]{1,2}[:-]){5}[0-9a-f]{1,2})(?=\s|$)/im.exec(await exec(command, args));
  if (!found) return null;
  const mac = found[1].split(/[:-]/).map((part) => part.padStart(2, "0").toLowerCase()).join(":");
  return /^(00:00:00:00:00:00|ff:ff:ff:ff:ff:ff)$/.test(mac) ? null : mac;
}

/**
 * Which network an address of this computer is on: the router's hardware address and
 * the subnet, because 192.168.1.x alone is the same at home and in a café. A Tailscale
 * address is its own network wherever the computer is. Null when it cannot be told.
 */
export async function networkIdentity(address, { platform = process.platform, exec = runLater, interfaces = networkInterfaces() } = {}) {
  const [a, b] = address.split(".").map(Number);
  if (a === 100 && b >= 64 && b <= 127) return `tailscale ${address}`;
  for (const [name, entries] of Object.entries(interfaces)) {
    const entry = entries?.find((e) => e.family === "IPv4" && e.address === address);
    if (!entry) continue;
    const gateway = await router(address, name, platform, exec);
    if (!gateway || !/^\d+\.\d+\.\d+\.\d+$/.test(gateway)) return null;
    let mac = await hardwareAddress(gateway, platform, exec);
    if (!mac) {
      // Not in the neighbour table yet: one packet to the router puts it there.
      await exec("ping", isWindows(platform) ? ["-n", "1", "-w", "500", gateway] : ["-c", "1", "-t", "1", gateway]);
      mac = await hardwareAddress(gateway, platform, exec);
    }
    if (!mac) return null;
    const mask = entry.netmask.split(".").map(Number);
    const subnet = address.split(".").map((part, i) => Number(part) & mask[i]);
    return `${mac} ${subnet.join(".")}/${mask.join(".")}`;
  }
  return null;
}

// Object properties and enum names only: everything Windows prints for people is
// translated, these are not. Reading rules needs no administrator rights.
const windowsScript = (address) => `
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$index = (Get-NetIPAddress -IPAddress '${address}').InterfaceIndex
$category = "$((Get-NetConnectionProfile -InterfaceIndex $index).NetworkCategory)"
$blocks = @(Get-NetFirewallRule -PolicyStore ActiveStore -Direction Inbound -Action Block -Enabled True | ForEach-Object {
  [pscustomobject]@{ program = "$(($_ | Get-NetFirewallApplicationFilter).Program)"; profile = "$($_.Profile)" }
})
ConvertTo-Json -Compress -Depth 3 ([pscustomobject]@{ category = $category; blocks = $blocks })
`;

const PROFILE_NAMES = { Public: "Public", Private: "Private", DomainAuthenticated: "Domain" };

const warning = (message, hint) => ({ code: "network", message, hint });

/** True when an enabled Block rule for this program covers the connection's profile. */
function blocked(found, program, env) {
  const plain = (path) =>
    String(path)
      .replace(/%([^%]+)%/g, (all, name) => env[Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase())] ?? all)
      .replaceAll("/", "\\")
      .toLowerCase();
  const profile = PROFILE_NAMES[found.category];
  if (!profile) return false;
  return [found.blocks ?? []].flat().some((rule) => {
    const covers = rule.profile.split(",").some((name) => ["Any", profile].includes(name.trim()));
    return covers && plain(rule.program) === plain(program);
  });
}

async function windowsWarning(address, tailscale, { exec, program, env }) {
  const output = await exec("powershell", ["-NoProfile", "-NonInteractive", "-Command", windowsScript(address)], 15_000);
  let found;
  try {
    found = JSON.parse(output.slice(output.indexOf("{")));
  } catch {
    return null;
  }
  if (blocked(found, program, env)) {
    return warning(
      "Windows Firewall is blocking phones from reaching insa-url.",
      "In Windows Security, open Firewall & network protection, then Allow an app through firewall, and allow insa-url for this kind of network." +
        (tailscale ? "" : " If others share this network, use Tailscale instead."),
    );
  }
  if (tailscale || found.category !== "Public") return null;
  return warning(
    "Windows will probably block your phone on this network.",
    "If it is your home Wi-Fi, set it to Private in Windows Settings. If others share it, use Tailscale.",
  );
}

async function macWarning(exec, program) {
  const firewall = "/usr/libexec/ApplicationFirewall/socketfilterfw";
  const state = /State = (\d)/.exec(await exec(firewall, ["--getglobalstate"]))?.[1];
  if (!state || state === "0") return null;
  if (state !== "2") {
    const answer = await exec(firewall, ["--getappblocked", program]);
    if (!/\bblocked\b/i.test(answer) || /permitted|not part/i.test(answer)) return null;
  }
  return warning(
    "The macOS firewall is blocking phones from reaching insa-url.",
    "In System Settings, open Network, Firewall, Options, and allow incoming connections for insa-url.",
  );
}

/**
 * Why a phone may fail to reach this address, or why it should not be used here, as an
 * ApiError; null when nothing is known to be wrong. Only reads.
 */
export async function networkWarning(
  address,
  { platform = process.platform, exec = runLater, interfaces = networkInterfaces(), program = process.execPath, env = process.env } = {},
) {
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(address)) return null;
  const [a, b] = address.split(".").map(Number);
  const tailscale = a === 100 && b >= 64 && b <= 127;
  if (isWindows(platform)) {
    const found = await windowsWarning(address, tailscale, { exec, program, env });
    if (found) return found;
  }
  if (platform === "darwin") {
    const found = await macWarning(exec, program);
    if (found) return found;
  }
  if (tailscale) return null;
  const mask = Object.values(interfaces).flat().find((entry) => entry?.address === address)?.netmask;
  const prefix = mask?.split(".").reduce((bits, part) => bits + Number(part).toString(2).replaceAll("0", "").length, 0);
  if (!prefix || prefix >= 22) return null;
  return warning(
    "This looks like a shared network.",
    "Others on it could read what your phone sends. Use Tailscale instead, or a network only you use.",
  );
}

/** Ends the process groups it was told about. Used where nothing else would. */
export async function reap(pids, { kill = process.kill.bind(process), wait = 3000 } = {}) {
  const signal = (name) =>
    pids.forEach((pid) => {
      try {
        kill(-pid, name);
      } catch {}
    });
  signal("SIGTERM");
  await new Promise((done) => setTimeout(done, wait));
  signal("SIGKILL");
}

// `node platform.mjs reap`: macOS and Linux do not end children with their parent, so
// this reads their ids from the runner and cleans up once the runner's end of the pipe
// closes, however the runner went.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv[2] === "reap") {
  let input = "";
  process.stdin.on("data", (chunk) => (input += chunk));
  process.stdin.on("close", () => reap(input.split("\n").map(Number).filter((pid) => pid > 1)));
}
