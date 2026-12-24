"use client";

import { useState } from "react";
import { Button, IconButton, Popover, useToast } from "@/components/ui";
import { api, toApiError } from "@/lib/api";
import { percent } from "@/lib/format";
import { set } from "@/lib/store";
import type { Update } from "@/lib/types";
import { Panel } from "./Reading";
import { Switch } from "./Switch";
import { useStore } from "./useStore";

function status({ state, progress, latest, version, checkedAt, error }: Update): string {
  if (state === "checking") return "Checking";
  if (state === "downloading") return `Downloading ${percent(progress) ?? ""}`;
  if (state === "installing") return "Installing";
  if (error) return `${error.message} ${error.hint}`;
  if (state === "ready") return `Version ${latest ?? ""} is ready.`;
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

/** The settings icon at the foot of the sidebar and the drawer. It opens upwards, from the bottom left. */
export function Settings() {
  const update = useStore((s) => s.update);
  return (
    <Popover label="Settings" side="top" align="start" className="w-72" trigger={<IconButton icon="settings" label="Settings" />}>
      <Panel />
      {update ? <Updates update={update} /> : null}
    </Popover>
  );
}
