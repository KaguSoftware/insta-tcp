"use client";

import { useState } from "react";
import { Button, IconButton, Loader, useToast } from "@/components/ui";
import { api, toApiError } from "@/lib/api";
import { set } from "@/lib/store";
import { useStore } from "./useStore";

/** Appears once a new version has been downloaded. It sits under a flexible gap, so nothing moves for it. */
export function Restart({ compact = false }: { compact?: boolean }) {
  const state = useStore((s) => s.update?.state);
  const { toast } = useToast();
  const [asking, setAsking] = useState(false);
  if (state !== "ready" && state !== "installing") return null;
  const loading = asking || state === "installing";

  const install = async () => {
    if (loading) return;
    setAsking(true);
    try {
      set({ update: await api.installUpdate() });
    } catch (cause) {
      const { message, hint } = toApiError(cause);
      toast({ title: message, description: hint, tone: "danger" });
    } finally {
      setAsking(false);
    }
  };

  return compact ? (
    <IconButton
      icon={loading ? <Loader size="sm" label="Installing the update" /> : "retry"}
      label="Restart to update"
      tooltipSide="right"
      variant="secondary"
      aria-busy={loading || undefined}
      onClick={() => void install()}
    />
  ) : (
    <Button icon="retry" className="w-full" loading={loading} onClick={() => void install()}>
      Restart to update
    </Button>
  );
}
