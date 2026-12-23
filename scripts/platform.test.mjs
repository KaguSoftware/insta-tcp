import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { listAddresses } from "./gateway.mjs";
import * as platform from "./platform.mjs";

test("the worker's Python is where each system puts it", () => {
  assert.equal(platform.venvPython("C:\\app\\worker", "win32"), "C:\\app\\worker\\.venv\\Scripts\\python.exe");
  assert.equal(platform.venvPython("/Applications/insa url/worker", "darwin"), "/Applications/insa url/worker/.venv/bin/python");
});

test("the control channel is a pipe or a short socket path", () => {
  assert.equal(platform.socketPath("insa-1", "win32"), "\\\\.\\pipe\\insa-1");
  assert.equal(platform.socketPath("insa-1", "darwin", "/var/folders/x/T"), "/var/folders/x/T/insa-1.sock");
  assert.equal(platform.socketPath("insa-1", "darwin", `/${"long".repeat(30)}`), "/tmp/insa-1.sock");
});

test("browser, shell, groups and signals per system", () => {
  assert.equal(platform.openCommand("http://x", "win32")[0], "rundll32");
  assert.deepEqual(platform.openCommand("http://x", "darwin"), ["open", ["http://x"]]);
  assert.equal(platform.openCommand("http://x", "linux")[0], "xdg-open");
  assert.ok(platform.needsShell("pnpm", "win32") && !platform.needsShell("uv", "win32"));
  assert.ok(!platform.needsShell("pnpm", "darwin"));
  assert.ok(platform.ownGroup("darwin") && !platform.ownGroup("win32"));
  assert.ok(platform.stopSignals("win32").includes("SIGBREAK"));
  assert.ok(!platform.stopSignals("darwin").includes("SIGBREAK"));
});

test("on Windows the web server cannot rename the window, elsewhere it is left alone", () => {
  assert.deepEqual(platform.keepTitleArgs("darwin"), []);
  assert.deepEqual(platform.keepTitleArgs("linux"), []);
  // What Next does on starting. Run for real, so a Node that stops allowing this is noticed.
  const script = 'const before = process.title; process.title = "next-server"; process.exit(process.title === before ? 0 : 1)';
  const result = spawnSync(process.execPath, [...platform.keepTitleArgs("win32"), "-e", script], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
});

test("the launcher gives the window the same title as the running app", () => {
  const launcher = readFileSync(new URL("../packaging/windows/launch.cmd", import.meta.url), "utf8");
  assert.ok(launcher.split(/\r?\n/).includes(`title ${platform.windowTitle}`));
});

test("a tree is ended with taskkill on Windows and by group elsewhere", () => {
  const calls = [];
  const deps = { kill: (...a) => calls.push(a), exec: (...a) => calls.push(a) };
  platform.killTree(42, { ...deps, platform: "win32" });
  platform.endTree(42, { ...deps, platform: "win32" });
  assert.deepEqual(calls.splice(0), [["taskkill", ["/pid", "42", "/T", "/F"]]]);
  platform.endTree(42, { ...deps, platform: "darwin" });
  platform.killTree(42, { ...deps, platform: "darwin" });
  assert.deepEqual(calls, [[-42, "SIGTERM"], [-42, "SIGKILL"]]);
});

test("the reaper asks first, then insists", async () => {
  const calls = [];
  await platform.reap([7, 8], { wait: 1, kill: (pid, signal) => calls.push(`${pid} ${signal}`) });
  assert.deepEqual(calls, ["-7 SIGTERM", "-8 SIGTERM", "-7 SIGKILL", "-8 SIGKILL"]);
});

test("names the program on a busy port on Windows", () => {
  const exec = (command) =>
    command === "netstat"
      ? "  TCP    127.0.0.1:3000   0.0.0.0:0   LISTENING   111\n  TCP    [::]:3000   [::]:0   LISTENING   111\n" +
        "  TCP    127.0.0.1:30001  0.0.0.0:0   LISTENING   222\n  TCP    127.0.0.1:3000   127.0.0.1:5000   ESTABLISHED   333\n"
      : "node.exe\r\nnode server.js\r\n";
  assert.equal(platform.portOwner(3000, { platform: "win32", exec }), "  node.exe (process 111)\n  node server.js");
});

test("names the program on a busy port on macOS", () => {
  const exec = (command) => (command === "lsof" ? "p555\nf23\n" : "/usr/local/bin/node server.js\n");
  assert.equal(
    platform.portOwner(3000, { platform: "darwin", exec }),
    "  node (process 555)\n  /usr/local/bin/node server.js",
  );
  assert.equal(platform.portOwner(3000, { platform: "darwin", exec: () => "" }), "");
});

const v4 = (address) => [{ address, family: "IPv4", netmask: "255.255.255.0" }];

test("a network is its router and subnet, read from Windows' tables", async () => {
  const calls = [];
  const exec = async (command) => {
    calls.push(command);
    if (command === "route") {
      return "Netzwerkziel  Netzwerkmaske  Gateway  Schnittstelle  Metrik\r\n" +
        "          0.0.0.0          0.0.0.0      192.168.1.1     192.168.1.20     35\r\n";
    }
    return "  192.168.1.1          aa-bb-cc-0d-0e-0f     dynamic\r\n";
  };
  const options = { platform: "win32", exec, interfaces: { "Wi-Fi": v4("192.168.1.20") } };
  assert.equal(await platform.networkIdentity("192.168.1.20", options), "aa:bb:cc:0d:0e:0f 192.168.1.0/255.255.255.0");
  assert.deepEqual(calls, ["route", "arp"]);
});

test("and from macOS', which shortens hardware addresses", async () => {
  let pinged = false;
  const exec = async (command) => {
    if (command === "netstat") return "Destination Gateway Flags Netif\ndefault 10.0.0.1 UGScg en0\ndefault 10.9.0.1 UGScIg utun3\n";
    if (command === "ping") return String((pinged = true));
    return pinged ? "? (10.0.0.1) at a4:83:e7:1:2:3 on en0 ifscope [ethernet]" : "? (10.0.0.1) at (incomplete) on en0";
  };
  const options = { platform: "darwin", exec, interfaces: { en0: v4("10.0.0.5") } };
  assert.equal(await platform.networkIdentity("10.0.0.5", options), "a4:83:e7:01:02:03 10.0.0.0/255.255.255.0");
});

test("no router, no answer or no such address is no identity; Tailscale is its own", async () => {
  const interfaces = { en0: v4("10.0.0.5") };
  const nothing = async () => "";
  for (const os of ["win32", "darwin", "linux"]) {
    assert.equal(await platform.networkIdentity("10.0.0.5", { platform: os, exec: nothing, interfaces }), null);
  }
  assert.equal(await platform.networkIdentity("10.0.0.9", { exec: nothing, interfaces }), null);
  assert.equal(await platform.networkIdentity("100.101.102.103", { exec: nothing, interfaces }), "tailscale 100.101.102.103");
});

// A German Windows: the script asks for objects and enum names, so nothing translated
// reaches the parsing.
const windows = (category, blocks = [], mask = "255.255.255.0", address = "192.168.1.20") => ({
  platform: "win32",
  program: "C:\\Program Files\\nodejs\\node.exe",
  env: { ProgramFiles: "C:\\Program Files" },
  interfaces: { "WLAN": [{ address, netmask: mask }] },
  exec: async (command, args) => {
    assert.equal(command, "powershell");
    assert.match(args.at(-1), /NetworkCategory/);
    assert.doesNotMatch(args.at(-1), /netsh|DisplayName/);
    return `WARNUNG: irgendwas\r\n${JSON.stringify({ category, blocks })}\r\n`;
  },
});
const warned = async (options, address = "192.168.1.20") => (await platform.networkWarning(address, options))?.message ?? null;
const node = "%programfiles%\\nodejs\\node.exe";

test("Windows: a Public network is warned about, a Private one is not", async () => {
  assert.match(await warned(windows("Public")), /probably block/);
  assert.equal(await warned(windows("Private")), null);
  assert.equal(await warned(windows("DomainAuthenticated")), null);
});

test("Windows: a Block rule for this node counts only on the current profile", async () => {
  const rule = (profile, program = node) => [{ program, profile }];
  assert.match(await warned(windows("Public", rule("Public"))), /Firewall is blocking/);
  assert.match(await warned(windows("Private", rule("Private, Public"))), /Firewall is blocking/);
  assert.match(await warned(windows("Private", { program: node, profile: "Any" })), /Firewall is blocking/, "a single rule");
  assert.equal(await warned(windows("Private", rule("Public"))), null);
  assert.equal(await warned(windows("Private", rule("Any", "C:\\other\\node.exe"))), null);
});

test("Windows: nothing readable is no warning from Windows", async () => {
  const options = { ...windows("Public"), exec: async () => "" };
  assert.equal(await warned(options), null);
});

test("a subnet larger than /22 looks shared, on any system", async () => {
  assert.match(await warned(windows("Private", [], "255.255.240.0")), /shared network/);
  assert.equal(await warned(windows("Private", [], "255.255.252.0")), null);
  const mac = { ...windows("Private", [], "255.255.0.0"), platform: "darwin", exec: async () => "" };
  assert.match(await warned(mac), /shared network/);
});

test("Tailscale is only warned about when the firewall itself blocks node", async () => {
  const address = "100.101.102.103";
  assert.equal(await warned(windows("Public", [], "255.0.0.0", address), address), null);
  const blockedThere = windows("Public", [{ program: node, profile: "Public" }], "255.255.255.255", address);
  assert.match(await warned(blockedThere, address), /Firewall is blocking/);
});

test("macOS: the application firewall, when it can be read", async () => {
  const mac = (state, app) => ({
    platform: "darwin",
    interfaces: {},
    program: "/usr/local/bin/node",
    exec: async (_, args) => (args[0] === "--getglobalstate" ? state : app),
  });
  const on = "Firewall is enabled. (State = 1)";
  assert.equal(await warned(mac("Firewall is disabled. (State = 0)", "")), null);
  assert.match(await warned(mac(on, "Incoming connection to the application is blocked")), /macOS firewall/);
  assert.equal(await warned(mac(on, "Incoming connection to the application is permitted")), null);
  assert.equal(await warned(mac(on, "The file is not part of the firewall")), null);
  assert.match(await warned(mac("Firewall is blocking all non-essential incoming connections. (State = 2)", "")), /macOS firewall/);
  assert.equal(await warned(mac("", "")), null);
});

test("macOS interfaces: en and Tailscale's utun, no bridges, vmnet or other tunnels", () => {
  const v4 = (address, mac = "a4:83:e7:00:00:01") => [{ address, family: "IPv4", internal: false, mac }];
  const found = listAddresses(
    {
      lo0: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
      utun3: v4("100.90.1.2", "00:00:00:00:00:00"),
      utun4: v4("10.8.0.2", "00:00:00:00:00:00"),
      en7: v4("192.168.1.20"),
      en0: v4("192.168.1.10"),
      bridge100: v4("192.168.64.1"),
      vmnet8: v4("172.16.0.1"),
      vmenet0: v4("192.168.65.1"),
      awdl0: v4("10.1.1.1"),
    },
    "darwin",
  );
  assert.deepEqual(found.map((a) => a.address), ["192.168.1.10", "192.168.1.20", "100.90.1.2"]);
  assert.match(found[2].label, /Tailscale/);
});
