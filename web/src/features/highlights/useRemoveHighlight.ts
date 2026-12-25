"use client";

import { useCallback } from "react";
import { useToast } from "@/components/ui";
import { toApiError } from "@/lib/api";
import type { Highlight } from "@/lib/types";
import { removeLater } from "./pending";

export function useRemoveHighlight() {
  const { toast } = useToast();
  return useCallback(
    (highlight: Highlight) => {
      const undo = removeLater(highlight, (cause) => {
        const { message, hint } = toApiError(cause);
        toast({ title: message, description: hint, tone: "danger" });
      });
      toast({ title: "Highlight removed", action: { label: "Undo", undo: true, onClick: undo } });
    },
    [toast],
  );
}
