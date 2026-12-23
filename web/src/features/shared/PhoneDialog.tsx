"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Dialog, Loader } from "@/components/ui";
import { api, toApiError, type Remote } from "@/lib/api";
import { clock } from "@/lib/format";
import { qr } from "@/lib/qr";
import { set } from "@/lib/store";
import { useMac } from "./shortcuts";
import { useStore } from "./useStore";

type Code = { url: string; expiresAt: string; shownAt: number };

/** How long a code is up with nobody pairing before help is offered. */
const HELP_AFTER = 40_000;

/** Dark on light whatever the theme, with the four-module margin scanners need. */
function QrCode({ text }: { text: string }) {
  const grid = qr(text);
  // Scanners need four light modules around it, whether or not the matrix brings them.
  const margin = 4 - grid.findIndex((row) => row.some(Boolean));
  const size = grid.length + margin * 2;
  const dark = grid.map((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : "")).join("")).join("");
  return (
    <svg viewBox={`${-margin} ${-margin} ${size} ${size}`} shapeRendering="crispEdges" role="img" aria-label="QR code for pairing your phone" className="size-full">
      <rect x={-margin} y={-margin} width={size} height={size} fill="#cfcdc4" />
      <path d={dark} fill="#121211" />
    </svg>
  );
}

function Switch({ on, busy, label, onChange }: { on: boolean; busy: boolean; label: string; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-busy={busy || undefined}
      onClick={() => !busy && onChange(!on)}
      className="flex min-h-11 w-full items-center justify-between gap-3 rounded-control text-left font-medium"
    >
      {label}
      <span aria-hidden className={`flex h-7 w-12 shrink-0 rounded-full p-1 transition-colors duration-200 ${on ? "bg-action" : "bg-fill"}`}>
        <span
          className={`size-5 rounded-full transition-transform duration-200 ease-out-soft motion-reduce:transition-none ${on ? "translate-x-5 bg-on-action" : "bg-muted"}`}
        />
      </span>
    </button>
  );
}

function Panel() {
  const mac = useMac();
  const [remote, setRemote] = useState<Remote | null>(null);
  const [code, setCode] = useState<Code | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [problem, setProblem] = useState<string | null>(null);
  /** The last look at the server failed; cleared as soon as one works. */
  const [unreachable, setUnreachable] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [paired, setPaired] = useState(false);
  const known = useRef<number | null>(null);

  const fail = useCallback((cause: unknown) => {
    const { message, hint } = toApiError(cause);
    setProblem(`${message} ${hint}`);
  }, []);

  const newCode = useCallback(async () => {
    setPaired(false);
    setCode(null);
    try {
      const next = await api.pairingCode();
      setNow(Date.now());
      setCode({ ...next, shownAt: Date.now() });
      setProblem(null);
    } catch (cause) {
      fail(cause);
    }
  }, [fail]);

  /** Takes in the server's state. A device that was not there before has used the code. */
  const take = useCallback((next: Remote) => {
    if (known.current !== null && next.devices.length > known.current) {
      setPaired(true);
      setCode(null);
    }
    known.current = next.devices.length;
    setRemote(next);
  }, []);

  useEffect(() => {
    let live = true;
    let first = true;
    const load = async () => {
      try {
        const next = await api.remote();
        if (!live) return;
        take(next);
        setUnreachable(null);
        if (first && next.enabled && !next.error) void newCode();
        first = false;
      } catch (cause) {
        if (!live) return;
        const { message, hint } = toApiError(cause);
        setUnreachable(`${message} ${hint}`);
      }
    };
    void load();
    // So a phone that has just paired shows up.
    const poll = setInterval(load, 3000);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      live = false;
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [take, fail, newCode]);

  const change = async (enabled: boolean, address?: string) => {
    setBusy(true);
    setCode(null);
    setPaired(false);
    try {
      const next = await api.setRemote(enabled, address);
      take(next);
      setProblem(null);
      if (next.enabled && !next.error) await newCode();
    } catch (cause) {
      fail(cause);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    try {
      const next = await api.removeDevice(id);
      known.current = next.devices.length;
      setRemote(next);
    } catch (cause) {
      fail(cause);
    }
  };

  const left = code ? Math.max(0, Math.ceil((Date.parse(code.expiresAt) - now) / 1000)) : 0;
  // The code waits for the first look at the network, so a warning is there before anyone
  // scans and nothing moves when it arrives.
  const checking = Boolean(remote?.checking);
  const stuck = Boolean(code && left && !checking && now - code.shownAt >= HELP_AFTER);
  const tailscale = remote?.addresses.some((a) => a.address === remote.address && a.label.startsWith("Tailscale"));
  const trouble = unreachable ?? (remote?.error ? `${remote.error.message} ${remote.error.hint}` : problem);

  return (
    <div className="pb-4">
      <Switch on={Boolean(remote?.enabled)} busy={busy || !remote} label="Phone access" onChange={(on) => void change(on)} />
      <p className="mt-1 text-sm text-muted">
        Open insa-url on your phone over your Wi-Fi or Tailscale. This computer still does the work. Use it on a network you trust.
      </p>
      {mac === null ? null : (
        <p className="mt-2 text-sm text-muted">
          {mac
            ? "macOS may ask once whether to accept incoming connections. Choose Allow."
            : "Windows may ask once whether to allow access. Private networks is the right choice."}
        </p>
      )}
      {trouble ? (
        <p role="alert" className="mt-3 text-sm text-danger">
          {trouble}
        </p>
      ) : null}

      {remote?.enabled && remote.addresses.length > 1 ? (
        <div role="group" aria-label="Network" className="mt-4 flex flex-col gap-2">
          {remote.addresses.map((option) => {
            const on = option.address === remote.address;
            return (
              <button
                key={option.address}
                type="button"
                aria-pressed={on}
                onClick={() => !on && !busy && void change(true, option.address)}
                className={`flex min-h-11 items-center justify-between gap-3 rounded-control px-3 text-left text-sm transition-transform duration-100 active:scale-[0.99] ${on ? "bg-mark" : "bg-fill"}`}
              >
                <span className="min-w-0 truncate">{option.label}</span>
                <span className="shrink-0 text-muted tabular-nums">{option.address}</span>
              </button>
            );
          })}
        </div>
      ) : null}

      {remote?.enabled && !remote.error ? (
        <div className="mt-4 flex flex-col items-center gap-3 text-center">
          {remote.warning && !checking && !paired ? (
            <div role="status" className="w-full rounded-control bg-fill px-3 py-2 text-left text-sm">
              <p className="font-medium text-danger">{remote.warning.message}</p>
              <p className="mt-1 text-muted">{remote.warning.hint}</p>
            </div>
          ) : null}
          {/* One box for every state, so nothing below it moves. */}
          <div className="grid size-52 shrink-0 place-items-center overflow-hidden rounded-control bg-fill">
            {paired ? (
              <p className="px-4 font-medium">Phone paired.</p>
            ) : checking ? (
              <Loader label="Checking this network" />
            ) : code && left ? (
              <QrCode text={code.url} />
            ) : code ? (
              <p className="px-4 text-sm text-muted">This code has expired.</p>
            ) : (
              <Loader label="Making a code" />
            )}
          </div>
          <p className="min-h-[5lh] w-full text-sm text-muted">
            {code && left && !checking ? (
              <>
                Scan it with the phone&rsquo;s camera. It works once, for <span className="tabular-nums">{clock(left)}</span> more.
                <span className="mt-1 block text-text [overflow-wrap:anywhere] select-all">{code.url}</span>
              </>
            ) : null}
          </p>
          <Button icon="retry" onClick={() => void newCode()}>
            {paired ? "Pair another phone" : "New code"}
          </Button>
          {/* Always takes its space, so appearing moves nothing. */}
          <p role="status" className={`min-h-[4lh] w-full text-sm text-muted ${stuck ? "" : "invisible"}`}>
            <span className="font-medium text-text">Phone not connecting?</span>{" "}
            {tailscale
              ? "Check that Tailscale is on, on both the phone and this computer."
              : "Check that it is on the same Wi-Fi as this computer."}{" "}
            {mac
              ? "Then check that the macOS firewall allows incoming connections for node."
              : "Then check that Windows lets Node.js through its firewall, with this network set to Private."}
          </p>
        </div>
      ) : null}

      {remote?.devices.length ? (
        <section aria-label="Paired phones" className="mt-5">
          <h3 className="text-sm font-[650] tracking-normal text-muted">Paired phones</h3>
          <ul>
            {remote.devices.map((device) => (
              <li key={device.id} className="flex min-h-14 items-center justify-between gap-3 border-t border-line py-2 first:border-t-0">
                <div className="min-w-0">
                  <p className="truncate">{device.name}</p>
                  <p className="text-xs text-muted">Last used {new Date(device.lastSeenAt).toLocaleDateString("en", { day: "numeric", month: "long" })}</p>
                </div>
                <Button icon="trash" aria-label={`Remove ${device.name}`} onClick={() => void remove(device.id)}>
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

export function PhoneDialog() {
  const open = useStore((s) => s.panel === "phone");
  return (
    <Dialog open={open} onOpenChange={(next) => set({ panel: next ? "phone" : null })} title="Use on your phone">
      <Panel />
    </Dialog>
  );
}
