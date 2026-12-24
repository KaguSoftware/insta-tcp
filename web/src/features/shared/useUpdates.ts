"use client";

import { useCallback, useEffect, useRef } from "react";
import { useToast } from "@/components/ui";
import { api } from "@/lib/api";
import { getState, set } from "@/lib/store";
import { useStore } from "./useStore";

const OFTEN = 2000;
const RARELY = 30 * 60 * 1000;

/**
 * Keeps `update` in the store. A phone is refused and it stays null. While an
 * update is installing the server is away for a while; once a different version
 * answers, the page reloads to match it.
 */
export function useUpdates() {
  const ready = useStore((s) => s.ready);
  const state = useStore((s) => s.update?.state);
  const busy = state === "checking" || state === "downloading" || state === "installing";
  const { toast } = useToast();
  const first = useRef<string | null>(null);

  const look = useCallback(async () => {
    try {
      const next = await api.update();
      first.current ??= next.version;
      if (next.version !== first.current) return location.reload();
      // Back with the old version: the install did not work.
      if (getState().update?.state === "installing" && next.state !== "installing" && next.error) {
        toast({ title: next.error.message, description: next.error.hint, tone: "danger" });
      }
      set({ update: next });
    } catch {
      // Refused, or away for now. What is already known stays.
    }
  }, [toast]);

  useEffect(() => {
    if (!ready) return;
    void look();
    const again = () => void look();
    addEventListener("focus", again);
    return () => removeEventListener("focus", again);
  }, [ready, look]);

  useEffect(() => {
    // Not gated on `ready` while busy: the event stream drops during an install.
    if (!ready && !busy) return;
    const timer = setInterval(() => void look(), busy ? OFTEN : RARELY);
    return () => clearInterval(timer);
  }, [ready, busy, look]);
}
