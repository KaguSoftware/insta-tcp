"use client";

import { useEffect, useState } from "react";
import { Button, IconButton, Popover, ScrollArea, useToast } from "@/components/ui";
import { api, ApiFailure, toApiError } from "@/lib/api";
import { percent } from "@/lib/format";
import { set } from "@/lib/store";
import type { ClaudeAccess, DesktopSettings, Update } from "@/lib/types";
import { copyText } from "../transcript/clipboard";
import { Panel } from "./Reading";
import { Switch } from "./Switch";
import { useStore } from "./useStore";

function status({ state, progress, latest, version, checkedAt, error }: Update): string {
  if (state === "checking") return "Checking";
  if (state === "downloading") return `Downloading ${percent(progress) ?? ""}`;
  if (state === "installing") return window.insa ? "Installing. The app closes and opens again." : "Installing";
  if (error) return `${error.message} ${error.hint}`;
  if (state === "ready") return `Version ${latest ?? ""} is ready.${window.insa ? " Restart to update closes the app and opens it again." : ""}`;
  if (latest && latest !== version) return `Version ${latest} is available.`;
  return checkedAt ? "Up to date" : "";
}

function Updates({ update }: { update: Update }) {
  const { toast } = useToast();
  const [saving, setSaving] = useState(false);
  const busy = update.state === "checking" || update.state === "downloading";

  const take = async (request: Promise<Update>) => {
    try {
      set({ update: await request });
    } catch (cause) {
      const { message, hint } = toApiError(cause);
      toast({ title: message, description: hint, tone: "danger" });
    }
  };

  return (
    <div className="mt-3 flex flex-col gap-2 border-t border-line pt-3">
      <p className="text-sm text-muted tabular-nums">Version {update.version}</p>
      {update.supported ? (
        <>
          <Button icon="retry" loading={busy} disabled={update.state === "installing"} onClick={() => void take(api.checkUpdate())}>
            Check for updates
          </Button>
          {/* Room for an error and its hint, so a new line moves nothing. */}
          <p role="status" className={`min-h-[3lh] text-sm tabular-nums ${update.error && !busy ? "text-danger" : "text-muted"}`}>
            {status(update)}
          </p>
          <Switch
            on={update.auto}
            busy={saving}
            label="Check automatically"
            onChange={(auto) => {
              setSaving(true);
              void take(api.setAutoUpdate(auto)).finally(() => setSaving(false));
            }}
          />
        </>
      ) : null}
    </div>
  );
}

/** What was last read, so the section opens as it was left. */
let access: ClaudeAccess | null = null;

/** Whether Claude Code may read the library. Only the computer itself is offered it. */
function ClaudeCode() {
  const { toast } = useToast();
  const [claude, setClaude] = useState(access);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [refused, setRefused] = useState(false);
  const [problem, setProblem] = useState("");

  const keep = (next: ClaudeAccess) => {
    access = next;
    setClaude(next);
    setProblem("");
  };

  useEffect(() => {
    let live = true;
    api.claude().then(
      (next) => {
        if (live) keep(next);
      },
      (cause) => {
        if (!live) return;
        if (cause instanceof ApiFailure && cause.error.code === "forbidden") return setRefused(true);
        const { message, hint } = toApiError(cause);
        setProblem(`${message} ${hint}`);
      },
    );
    return () => {
      live = false;
    };
  }, []);

  if (refused) return null;

  const change = async (enabled: boolean) => {
    setSaving(true);
    setCopied(false);
    try {
      keep(await api.setClaude(enabled));
    } catch (cause) {
      const { message, hint } = toApiError(cause);
      toast({ title: message, description: hint, tone: "danger" });
    } finally {
      setSaving(false);
    }
  };

  const copy = (command: string) =>
    copyText(command).then(
      () => setCopied(true),
      () => toast({ title: "That could not be copied.", description: "Select the command and copy it yourself.", tone: "danger" }),
    );

  const trouble = claude?.error ? `${claude.error.message} ${claude.error.hint}` : problem;

  return (
    <div className="mt-3 flex flex-col gap-2 border-t border-line pt-3">
      <Switch on={claude?.enabled ?? false} busy={!claude || saving} label="Claude Code" onChange={(on) => void change(on)} />
      <p className="text-sm text-muted">Claude can read your transcripts and mark them as used. What it reads leaves this computer.</p>
      {trouble ? (
        <p role="alert" className="text-sm text-danger">
          {trouble}
        </p>
      ) : null}
      {/* Not while the port is taken: the command would send the token to whatever has it. */}
      {claude?.command && !claude.error ? (
        <>
          <p className="text-sm text-muted">Claude Code was not told by itself. Run this in a terminal once.</p>
          <p className="rounded-control bg-fill px-3 py-2 text-sm select-all [overflow-wrap:anywhere]">{claude.command}</p>
          <Button icon={copied ? "check" : "copy"} onClick={() => void copy(claude.command!)}>
            Copy command
          </Button>
          <span role="status" className="sr-only">
            {copied ? "Copied" : ""}
          </span>
        </>
      ) : null}
    </div>
  );
}

/** What was last read, so the switches open where they were left instead of flicking over. */
let known: DesktopSettings | null = null;

/** How the desktop app behaves. Kept by the app itself, not by the page. */
function DesktopSwitches() {
  const { toast } = useToast();
  const [settings, setSettings] = useState(known);
  const [saving, setSaving] = useState<keyof DesktopSettings | null>(null);

  const keep = (next: DesktopSettings) => {
    known = next;
    setSettings(next);
  };

  useEffect(() => {
    let live = true;
    window.insa?.settings().then(
      (next) => {
        if (live) keep(next);
      },
      () => {
        if (live) toast({ title: "These settings could not be read.", description: "Close the panel and open it again.", tone: "danger" });
      },
    );
    return () => {
      live = false;
    };
  }, [toast]);

  const save = async (name: keyof DesktopSettings, on: boolean) => {
    setSaving(name);
    try {
      const next = await window.insa?.setSettings({ [name]: on });
      if (next) keep(next);
    } catch {
      toast({ title: "That setting was not saved.", description: "Try again.", tone: "danger" });
    } finally {
      setSaving(null);
    }
  };

  return (
    <div className="mt-3 flex flex-col gap-2 border-t border-line pt-3">
      <Switch
        on={settings?.closeToTray ?? false}
        busy={!settings || saving !== null}
        label="Keep running when closed"
        hint="Transcripts finish and your phone stays connected."
        onChange={(on) => void save("closeToTray", on)}
      />
      <Switch on={settings?.openAtLogin ?? false} busy={!settings || saving !== null} label="Open at login" onChange={(on) => void save("openAtLogin", on)} />
      <Switch
        on={settings?.offerLinks ?? false}
        busy={!settings || saving !== null}
        label="Offer copied links"
        hint="Copy an Instagram or YouTube link anywhere and a notification offers to add it."
        onChange={(on) => void save("offerLinks", on)}
      />
    </div>
  );
}

/** Rendered only while the panel is open, so only ever in the page, where `window` is. */
function Contents() {
  const update = useStore((s) => s.update);
  const here = useStore((s) => s.remote === "yes");
  // A window can be short: the panel then scrolls inside itself.
  return (
    <ScrollArea className="-m-3 max-h-[var(--radix-popover-content-available-height)] rounded-field" scrollerProps={{ tabIndex: -1 }}>
      <div className="p-3">
        <Panel />
        {update ? <Updates update={update} /> : null}
        {window.insa ? <DesktopSwitches /> : null}
        {here ? <ClaudeCode /> : null}
      </div>
    </ScrollArea>
  );
}

/** The settings icon at the foot of the sidebar and the drawer. It opens upwards, from the bottom left. */
export function Settings() {
  return (
    <Popover label="Settings" side="top" align="start" className="w-72" trigger={<IconButton icon="settings" label="Settings" />}>
      <Contents />
    </Popover>
  );
}
