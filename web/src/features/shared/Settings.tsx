"use client";

import { useEffect, useState } from "react";
import { Button, IconButton, Popover, ScrollArea, useToast } from "@/components/ui";
import { api, toApiError } from "@/lib/api";
import { percent } from "@/lib/format";
import { set } from "@/lib/store";
import type { DesktopSettings, Update } from "@/lib/types";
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
    </div>
  );
}

/** Rendered only while the panel is open, so only ever in the page, where `window` is. */
function Contents() {
  const update = useStore((s) => s.update);
  const body = (
    <>
      <Panel />
      {update ? <Updates update={update} /> : null}
    </>
  );
  if (!window.insa) return body;
  // The desktop window can be short: the panel then scrolls inside itself.
  return (
    <ScrollArea className="-m-3 max-h-[var(--radix-popover-content-available-height)] rounded-field" scrollerProps={{ tabIndex: -1 }}>
      <div className="p-3">
        {body}
        <DesktopSwitches />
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
