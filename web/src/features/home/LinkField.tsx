"use client";

import { useEffect, useRef, useState } from "react";
import { Button, ScrollArea } from "@/components/ui";
import { percent, postLinks, splitLinks } from "@/lib/format";
import { set } from "@/lib/store";
import { addFiles, pasteLink } from "../shared/intake";
import { useRoomy, useSecure } from "../shared/media";
import { FIELD, takeWanted } from "../shared/nav";
import { useAddLinks } from "../shared/useAddLinks";
import { useStore } from "../shared/useStore";

const text = "col-start-1 row-start-1 min-w-0 py-2.5 text-base leading-6 [overflow-wrap:anywhere] whitespace-pre-wrap";
const second = "h-12! sm:h-10! sm:pointer-coarse:h-11!";

/** Where new transcripts go. Opens the folder dialog. */
function FolderChoice() {
  const name = useStore((s) => s.folders.find((f) => f.id === s.target)?.name);
  return (
    <div className="mt-2 flex min-w-0">
      <Button
        variant="quiet"
        icon="folder"
        aria-haspopup="dialog"
        className="-ml-3 max-w-full min-w-0 shrink!"
        onClick={() => set({ folderPanel: { mode: "target" } })}
      >
        <span className="flex max-w-[min(20rem,60vw)] gap-1.5">
          <span className="shrink-0 py-1 text-muted">Folder</span>
          <span dir="auto" className="truncate py-1">
            {name ?? "No folder"}
          </span>
        </span>
      </Button>
    </div>
  );
}

/**
 * The link field with what goes under it, on New and on the dashboard. `full` is New's: it takes
 * the cursor and offers files.
 */
export function LinkField({
  full = false,
  onFocusChange,
  onBusyChange,
  onSend,
}: {
  full?: boolean;
  onFocusChange?: (focused: boolean) => void;
  onBusyChange?: (busy: boolean) => void;
  /** Something is on its way in. */
  onSend?: () => void;
}) {
  const roomy = useRoomy();
  const secure = useSecure();
  const add = useAddLinks();
  const draft = useStore((s) => s.draft);
  const notice = useStore((s) => s.notice);
  const adding = useStore((s) => s.adding);
  const model = useStore((s) => s.model.transcribe);
  const [sending, setSending] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const transcribe = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Asked for by New, or a mouse: otherwise a keyboard would cover half a phone.
    if (full && (takeWanted() || matchMedia("(pointer: fine)").matches)) field.current?.focus({ preventScroll: true });
  }, [full]);

  const submit = async () => {
    if (sending) return;
    // A whole message pasted in: take the links out of it.
    const found = postLinks(draft);
    const urls = found.length ? found : splitLinks(draft);
    if (!urls.length) {
      set({ notice: "Paste an Instagram or YouTube link first." });
    } else if (urls.length > 50) {
      set({ notice: "That is more than 50 links. Add them in smaller groups." });
    } else {
      setSending(true);
      onBusyChange?.(true);
      onSend?.();
      await add(urls);
      setSending(false);
      onBusyChange?.(false);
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
    <>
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
              aria-label="Instagram or YouTube links"
              aria-describedby="field-note"
              aria-invalid={notice ? true : undefined}
              placeholder={roomy ? "Paste Instagram or YouTube links" : "Paste a link"}
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="off"
              enterKeyHint="go"
              onFocus={() => onFocusChange?.(true)}
              onBlur={() => onFocusChange?.(false)}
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
          <Button icon="paste" onClick={paste} className={second}>
            Paste link
          </Button>
        ) : null}
        {full ? (
          <>
            <Button icon="file-drop" onClick={() => picker.current?.click()} className={second}>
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
                if (files.length) onSend?.();
                void addFiles(files).then((id) => add.open(id));
              }}
            />
          </>
        ) : null}
      </div>
      <FolderChoice />
      {/* Two lines are always kept, so a message never pushes what is below. On a phone they are also the gap. */}
      <p id="field-note" aria-live="polite" className={`min-h-10 pt-1 text-sm leading-[1.2] tabular-nums sm:mt-1 sm:min-h-11 ${notice ? "text-danger" : "text-muted"}`}>
        {line ?? <span className="pointer-coarse:invisible">You can also drop files anywhere on this page.</span>}
      </p>
    </>
  );
}
