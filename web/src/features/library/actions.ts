"use client";

import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef } from "react";
import { useToast } from "@/components/ui";
import { api, toApiError } from "@/lib/api";
import { plainText, toParagraphs, toSentences } from "@/lib/format";
import { slidesText } from "@/lib/slides";
import { getState, hide, set, upsert } from "@/lib/store";
import type { Job, Selection } from "@/lib/types";
import { transcripts } from "../transcript/cache";
import { copyText } from "../transcript/clipboard";
import { HISTORY } from "../shared/nav";
import { returned } from "./Entry";
import { refreshStats } from "./stats";

export type Action = "copy" | "open" | "cancel" | "retry" | "delete";

/** Replaces a job outright, past the newest-wins rule. For changes shown before the server agrees. */
const put = (job: Job) => set((s) => ({ ...s, jobs: { ...s.jobs, [job.id]: job } }));

const row = (root: ParentNode, id: string) => root.querySelector<HTMLElement>(`[data-row="${id}"]`);

async function text(job: Job): Promise<string> {
  const { slides } = job;
  const { original } = await transcripts.load(job);
  if (slides) return slidesText(original);
  return plainText(toParagraphs(toSentences(original)), false);
}

/** Says what went wrong. */
export function useFail() {
  const { toast } = useToast();
  return useCallback(
    (cause: unknown) => {
      const { message, hint } = toApiError(cause);
      toast({ title: message, description: hint, tone: "danger" });
    },
    [toast],
  );
}

const counted = (n: number) => `${n} transcript${n === 1 ? "" : "s"}`;

/** Copy and Export for many at once: a selection, or a whole folder. */
export function useManyActions() {
  const { toast } = useToast();
  const fail = useFail();

  /** `total` is how many were asked for, to say what was left out. */
  const copy = useCallback(
    async (selection: Selection, total: number | null, also = "") => {
      const asked = api.text(selection);
      const words = asked.then(({ text, count }) => {
        // Nothing to copy must not empty the clipboard.
        if (!count) throw new Error("Nothing to copy.");
        return text;
      });
      words.catch(() => {});
      const done = (count: number) => {
        const left = total === null ? 0 : total - count;
        toast({
          title: `Copied ${counted(count)}${also}.`,
          description: left > 0 ? (left === 1 ? "1 unfinished one was left out." : `${left} unfinished ones were left out.`) : undefined,
        });
      };
      try {
        await copyText(words);
        done((await asked).count);
      } catch {
        const result = await asked.catch((cause) => void fail(cause));
        if (!result) return;
        if (!result.count) {
          toast({ title: "There is nothing finished to copy." });
          return;
        }
        // A plain-HTTP page may have run out of the click's permission: a new click has the words ready.
        toast({
          title: "Not copied yet.",
          action: {
            label: "Copy now",
            onClick: () =>
              void copyText(result.text).then(
                () => done(result.count),
                () => toast({ title: "Could not copy.", description: "Export the transcripts instead.", tone: "danger" }),
              ),
          },
        });
      }
    },
    [toast, fail],
  );

  const save = useCallback(
    async (selection: Selection) => {
      try {
        const a = document.createElement("a");
        a.href = (await api.bundle(selection)).path;
        a.download = "";
        a.click();
      } catch (cause) {
        fail(cause);
      }
    },
    [fail],
  );

  return { copy, save };
}

/** Delete for a selection: the rows go at once, and one Undo brings them all back. */
export function useDeleteMany() {
  const { toast } = useToast();
  const fail = useFail();
  return useCallback(
    (ids: string[]) => {
      hide(ids, true);
      const removed = api.batch(ids, { action: "delete" }).then(
        () => {
          refreshStats();
          return true;
        },
        (cause) => {
          hide(ids, false);
          fail(cause);
          return false;
        },
      );
      toast({
        title: `Deleted ${counted(ids.length)}`,
        action: {
          label: "Undo",
          undo: true,
          onClick: async () => {
            if (!(await removed)) return;
            try {
              const { jobs } = await api.batch(ids, { action: "restore" });
              // The stream may already have announced the removal.
              for (const job of jobs) {
                if (!getState().jobs[job.id]) put(job);
                returned.add(job.id);
              }
              hide(ids, false);
              refreshStats();
            } catch (cause) {
              fail(cause);
            }
          },
        },
      });
    },
    [toast, fail],
  );
}

/** What the more menu does. `from` is the list the entry sits in, for focus and "the next one". */
export function useJobActions() {
  const router = useRouter();
  const path = usePathname();
  const { toast } = useToast();
  const current = useRef(path);
  useEffect(() => {
    current.current = path;
  }, [path]);

  return useCallback(
    async (job: Job, action: Action, from: HTMLElement | null) => {
      const fail = (cause: unknown) => {
        const { message, hint } = toApiError(cause);
        toast({ title: message, description: hint, tone: "danger" });
      };

      if (action === "open") {
        if (job.url) window.open(job.url, "_blank", "noopener,noreferrer");
        return;
      }

      if (action === "copy") {
        try {
          const words = text(job);
          await copyText(words);
          toast({ title: (await words) ? "Copied" : job.slides ? "There is no text to copy." : "There is no speech to copy." });
        } catch {
          toast({ title: "Could not copy.", description: "Open the transcript and copy it from there.", tone: "danger" });
        }
        return;
      }

      if (action === "cancel" || action === "retry") {
        const shown: Job = { ...job, status: action === "cancel" ? "cancelled" : "queued", progress: null, error: null };
        put(shown);
        try {
          upsert(await api[action](job.id));
        } catch (cause) {
          if (getState().jobs[job.id] === shown) put(job);
          fail(cause);
        }
        return;
      }

      // Delete: gone at once, and focus moves to the neighbour so the keyboard is not lost.
      const ids = [...(from?.querySelectorAll<HTMLElement>("[data-row]") ?? [])].map((a) => a.dataset.row!);
      const at = ids.indexOf(job.id);
      const next = ids[at + 1] ?? ids[at - 1];
      // Found now: the list may be gone from the page by the time it is needed.
      const fallback = from?.closest("[data-library]")?.querySelector<HTMLElement>("[data-fallback]");
      const open = current.current === `/t/${job.id}`;
      hide(job.id, true);
      if (open) router.push(next ? `/t/${next}` : HISTORY);
      // After the row and its menu have gone, or the menu takes focus back to nothing.
      setTimeout(() => {
        const target = (from && next && row(from, next)) || fallback;
        target?.focus({ preventScroll: true });
      }, 60);
      const removed = api.remove(job.id).then(
        () => true,
        (cause) => {
          hide(job.id, false);
          if (open) router.push(`/t/${job.id}`);
          fail(cause);
          return false;
        },
      );
      toast({
        title: "Deleted",
        action: {
          label: "Undo",
          undo: true,
          onClick: async () => {
            if (!(await removed)) return;
            try {
              const restored = await api.restore(job.id);
              // The stream may already have announced the removal.
              if (!getState().jobs[job.id]) put(restored);
              returned.add(job.id);
              hide(job.id, false);
              if (open) router.push(`/t/${job.id}`);
              setTimeout(() => from?.isConnected && row(from, job.id)?.focus({ preventScroll: true }), 60);
            } catch (cause) {
              fail(cause);
            }
          },
        },
      });
    },
    [router, toast],
  );
}
