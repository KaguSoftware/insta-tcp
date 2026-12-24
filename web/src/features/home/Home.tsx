"use client";

import { useAnimate, useReducedMotion } from "motion/react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Mascot } from "@/components/mascot";
import { Button, ScrollArea, useToast } from "@/components/ui";
import { toApiError } from "@/lib/api";
import { instagramLinks, percent, splitLinks } from "@/lib/format";
import { set } from "@/lib/store";
import { addFiles, addLinks, pasteLink, transcribeAgain, type Added } from "../shared/intake";
import { useRoomy, useSecure } from "../shared/media";
import { FIELD, takeWanted } from "../shared/nav";
import { useStore } from "../shared/useStore";
import { InProgress, Steps } from "./Sections";

const text = "col-start-1 row-start-1 min-w-0 py-2.5 text-base leading-6 [overflow-wrap:anywhere] whitespace-pre-wrap";

export function Home() {
  const roomy = useRoomy();
  const secure = useSecure();
  const reduced = useReducedMotion();
  const [cat, animate] = useAnimate<HTMLDivElement>();
  // The cat pounces on each new link. The only thing that bounces.
  const pounce = () => {
    if (!reduced) void animate(cat.current, { y: [0, -18, 0], scaleY: [1, 1.06, 1] }, { type: "spring", bounce: 0.45, duration: 0.55 });
  };
  const router = useRouter();
  const { toast } = useToast();
  const draft = useStore((s) => s.draft);
  const notice = useStore((s) => s.notice);
  const adding = useStore((s) => s.adding);
  const model = useStore((s) => s.model.transcribe);
  const [sending, setSending] = useState(false);
  const [focused, setFocused] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const transcribe = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Asked for by New, or a mouse: otherwise a keyboard would cover half a phone.
    if (takeWanted() || matchMedia("(pointer: fine)").matches) field.current?.focus({ preventScroll: true });
  }, []);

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

  /** Opens what went in, and says what was already there. */
  const report = ({ open: id, existing, repeats }: Added) => {
    open(id);
    if (existing) {
      const url = existing.status === "done" ? existing.url : null;
      toast({ title: "Already in your library", action: url ? { label: "Transcribe again", onClick: () => void again(url) } : undefined });
    } else if (repeats) {
      toast({ title: repeats === 1 ? "1 link was already in your library." : `${repeats} links were already in your library.` });
    }
  };

  const submit = async () => {
    if (sending) return;
    // A whole message pasted in: take the links out of it.
    const found = instagramLinks(draft);
    const urls = found.length ? found : splitLinks(draft);
    if (!urls.length) {
      set({ notice: "Paste an Instagram link first." });
    } else if (urls.length > 50) {
      set({ notice: "That is more than 50 links. Add them in smaller groups." });
    } else {
      setSending(true);
      pounce();
      report(await addLinks(urls));
      setSending(false);
    }
    field.current?.focus({ preventScroll: true });
  };

  const paste = async () => {
    // Enter then does the rest.
    if (await pasteLink()) transcribe.current?.querySelector("button")?.focus({ preventScroll: true });
  };

  const modelLine =
    model.state === "downloading" ? (
      <>
        Downloading the speech model <span aria-hidden>{percent(model.progress) ?? ""}</span>
      </>
    ) : model.state === "missing" ? (
      "The speech model downloads once, with your first video."
    ) : null;
  const line = notice ?? (adding ? `Adding ${adding === 1 ? "your file" : `${adding} files`}` : modelLine);

  return (
    <main className="mx-auto w-full max-w-[40rem] px-5 pt-[clamp(1rem,4svh,4rem)] pb-24 sm:pt-[clamp(2rem,10svh,7rem)] lg:pt-[clamp(4rem,20svh,13rem)]">
      <title>New transcript</title>
      <h1 className="sr-only">Turn videos and carousels into text</h1>
      <div ref={cat} className="relative z-10 mr-32 ml-auto w-fit origin-bottom sm:mr-[10.5rem]">
        <Mascot
          state={adding || sending ? "fetching" : notice ? "error" : "idle"}
          attentive={focused || Boolean(draft)}
          size={104}
          tail="hang"
          className="block"
        />
      </div>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="flex items-end gap-2 rounded-field bg-surface py-2.5 pr-2.5 pl-4 shadow-lift has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:outline-offset-2 has-[textarea:focus-visible]:outline-muted sm:pl-5"
      >
        <ScrollArea className="max-h-60 min-w-0 flex-1" scrollerProps={{ tabIndex: -1 }}>
          {/* The hidden copy gives the box its height. */}
          <div className="grid">
            <div aria-hidden className={`${text} invisible`}>
              {`${draft} `}
            </div>
            <textarea
              ref={field}
              id={FIELD}
              rows={1}
              value={draft}
              aria-label="Instagram links"
              aria-describedby="field-note"
              aria-invalid={notice ? true : undefined}
              placeholder={roomy ? "Paste reel or carousel links" : "Paste a post link"}
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="off"
              enterKeyHint="go"
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              onChange={(e) => set({ draft: e.target.value, notice: null })}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void submit();
                }
              }}
              className={`${text} resize-none overflow-hidden bg-transparent outline-none focus-visible:outline-none`}
            />
          </div>
        </ScrollArea>
        <div ref={transcribe} className="flex">
          <Button type="submit" variant="primary" loading={sending} className="h-11">
            Transcribe
          </Button>
        </div>
      </form>

      <div className="mt-3 grid auto-cols-fr grid-flow-col gap-2 sm:flex">
        {secure ? (
          <Button icon="paste" onClick={paste} className="h-12! sm:h-10! sm:pointer-coarse:h-11!">
            Paste link
          </Button>
        ) : null}
        <Button icon="file-drop" onClick={() => picker.current?.click()} className="h-12! sm:h-10! sm:pointer-coarse:h-11!">
          Choose a file
        </Button>
        <input
          ref={picker}
          type="file"
          accept="video/*,audio/*"
          multiple
          hidden
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = "";
            if (files.length) pounce();
            void addFiles(files).then(open);
          }}
        />
      </div>
      {/* Two lines are always kept, so a message never pushes what is below. On a phone they are also the gap. */}
      <p id="field-note" aria-live="polite" className={`min-h-10 pt-1 text-sm leading-[1.2] tabular-nums sm:mt-1 sm:min-h-11 ${notice ? "text-danger" : "text-muted"}`}>
        {line ?? <span className="pointer-coarse:invisible">You can also drop files anywhere on this page.</span>}
      </p>

      <div className="*:mt-10 [&>*:first-child]:mt-0">
        <InProgress />
        <Steps />
      </div>
    </main>
  );
}
