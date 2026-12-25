import { useRouter } from "next/navigation";
import { useMemo } from "react";
import { useToast } from "@/components/ui";
import { toApiError } from "@/lib/api";
import { addLinks, transcribeAgain, type AddOptions } from "./intake";

/** Adds links, opens what went in, and says what was already there. `open` goes to a transcript. */
export function useAddLinks() {
  const router = useRouter();
  const { toast } = useToast();
  return useMemo(() => {
    const open = (id: string | null) => {
      if (id) router.push(`/t/${id}`);
    };
    const again = async (url: string) => {
      try {
        open(await transcribeAgain(url));
      } catch (cause) {
        const { message, hint } = toApiError(cause);
        toast({ title: message, description: hint, tone: "danger" });
      }
    };
    const add = async (urls: string[], options?: AddOptions) => {
      const { open: id, existing, repeats } = await addLinks(urls, options);
      open(id);
      if (existing) {
        const url = existing.status === "done" ? existing.url : null;
        toast({ title: "Already in your library", action: url ? { label: "Transcribe again", onClick: () => void again(url) } : undefined });
      } else if (repeats) {
        toast({ title: repeats === 1 ? "1 link was already in your library." : `${repeats} links were already in your library.` });
      }
    };
    return Object.assign(add, { open });
  }, [router, toast]);
}
