"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, ViewTransition } from "react";
import { Mascot, type MascotState } from "@/components/mascot";
import { CopyIcon, PlayPauseIcon } from "@/components/icons";
import { Button, IconButton, Menu, SegmentedControl, Tooltip, useToast, type MenuItem } from "@/components/ui";
import { api, toApiError } from "@/lib/api";
import { direction, jobName, languageName, percent, plainText, sentenceAt, spoken, toParagraphs, toSentences } from "@/lib/format";
import { slideCount, slidesHtml, slidesText } from "@/lib/slides";
import { getState, hide, isSending, newestFirst, set, upsert } from "@/lib/store";
import type { Job, TranscriptLang } from "@/lib/types";
import { Cover, folderItem } from "../library/Entry";
import { goNew, HISTORY } from "../shared/nav";
import { Reading } from "../shared/Reading";
import { ariaKeys, keyLabel, useShortcut } from "../shared/shortcuts";
import { StateMessage } from "../shared/StateMessage";
import { Swap } from "../shared/Swap";
import { useSecure } from "../shared/media";
import { useStore } from "../shared/useStore";
import { seek, toggle, useAudio } from "./audio";
import { prefetch } from "./cache";
import { canAwaitCopy, copyRich, copyText } from "./clipboard";
import { usePictures } from "./pictures";
import { Player } from "./Player";
import { useFollow, usePlace, useStayAtBottom } from "./scroll";
import { Slides } from "./Slides";
import { useJob } from "./useJob";
import { useLines } from "./useLines";
import { Words } from "./Words";

// Cover and title travel from the library, but not between neighbours: there the page slides.
const MORPH = { "nav-prev": "none", "nav-next": "none", default: "morph" };
const MORPH_TITLE = { ...MORPH, default: "morph-title" };

const column = "mx-auto w-full px-4 sm:px-5 [--read-scale:0.9] sm:[--read-scale:1]";
const columnWidth = "calc(var(--read-size, 21px) * 31 + 2.5rem)";
const width = { maxWidth: columnWidth };
/** Buttons share the row evenly on a phone, so three of them and "more" fit at 360px. */
const tool = "max-sm:flex-1 max-sm:gap-1.5! max-sm:px-1.5! max-sm:text-sm!";
const LANGUAGES = [
  { value: "original", label: "Original" },
  { value: "english", label: "English" },
] as const;

const PHONE = "(max-width: 639px)";
function usePhone() {
  return useSyncExternalStore(
    (changed) => {
      const query = matchMedia(PHONE);
      query.addEventListener("change", changed);
      return () => query.removeEventListener("change", changed);
    },
    () => matchMedia(PHONE).matches,
    () => false,
  );
}

/** True while the strip is held at the top of the screen. */
function useStuck(strip: HTMLElement | null) {
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    if (!strip) return;
    const look = () => setStuck(scrollY > 0 && strip.getBoundingClientRect().top <= parseFloat(getComputedStyle(strip).top) + 0.5);
    addEventListener("scroll", look, { passive: true });
    addEventListener("resize", look);
    return () => {
      removeEventListener("scroll", look);
      removeEventListener("resize", look);
    };
  }, [strip]);
  return stuck;
}

export function TranscriptScreen({ id }: { id: string }) {
  const router = useRouter();
  const { job, missing } = useJob(id);
  if (job) return <Reader job={job} />;
  return (
    <main className={`${column} pt-8 pb-24 lg:pt-16`} style={width}>
      <title>insa-url</title>
      {missing ? (
        <StateMessage state="asleep" title="That transcript is not here.">
          <Button variant="primary" icon="plus" onClick={() => goNew(`/t/${id}`, router.push)}>
            New transcript
          </Button>
        </StateMessage>
      ) : null}
    </main>
  );
}

function Reader({ job }: { job: Job }) {
  const router = useRouter();
  const phone = usePhone();
  const { toast } = useToast();
  const model = useStore((s) => s.model);
  const folders = useStore((s) => s.folders);
  const lines = useLines(job.id, job);
  const [wanted, setWanted] = useState(false);
  const [times, setTimes] = useState(false);
  const [caption, setCaption] = useState(false);
  const [copied, setCopied] = useState(false);
  const [follow, setFollow] = useState(false);
  const [open, setOpen] = useState(false);
  const [aa, setAa] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [audio, setAudio] = useState<HTMLAudioElement | null>(null);
  const [strip, setStrip] = useState<HTMLDivElement | null>(null);
  const stuck = useStuck(strip);
  const page = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const running = job.status === "queued" || job.status === "downloading" || job.status === "transcribing";
  const done = job.status === "done";
  const translating = job.translation === "queued" || job.translation === "running";
  const foreign = Boolean(job.language) && job.language !== "en";
  // Whether this job was seen running, so that finishing can be shown once.
  const [sawRun, setSawRun] = useState(running);
  if (running && !sawRun) setSawRun(true);
  const [rested, setRested] = useState(false);
  const finished = sawRun && done;
  useEffect(() => {
    if (!finished) return;
    const timer = setTimeout(() => setRested(true), 2200);
    return () => clearTimeout(timer);
  }, [finished]);
  // The original stays until the whole translation is here, then the two swap once.
  const next: TranscriptLang = wanted && foreign && job.translation === "done" && lines.english.length ? "english" : "original";
  const [lang, setLang] = useState<TranscriptLang>("original");
  const segments = lang === "english" ? lines.english : lines.original;
  /** A job made of pictures has slides, not speech: no sentences, player or language. */
  const slides = job.slides;
  const sentences = useMemo(() => (slides ? [] : toSentences(segments)), [slides, segments]);
  const paragraphs = useMemo(() => toParagraphs(sentences), [sentences]);
  const flat = useMemo(() => paragraphs.flatMap((p) => p.sentences), [paragraphs]);
  const silent = !slides && done && lines.complete && !lines.original.length;
  const readable = done && !silent;

  const playable = done && job.hasAudio && !silent;
  const at = useAudio(audio, (a) => (a.paused && a.currentTime === 0 ? -1 : sentenceAt(flat, a.currentTime)), -1);
  const active = flat[at]?.key ?? null;
  const playing = useAudio(audio, (a) => !a.paused, false);
  const stopFollow = useCallback(() => setFollow(false), []);
  useFollow(follow, playing ? active : null, stopFollow);
  // Slides have their places from the start, so the page does not grow under the reader.
  useStayAtBottom(page, running && !slides);
  const ready = slides ? lines.complete : paragraphs.length > 0 && (running || lines.complete);
  const keepPlace = usePlace(job.id, `${times}:${lang}`, ready);

  // A tick later than the data, so the place is measured on the old text.
  useEffect(() => {
    if (next === lang) return;
    const timer = setTimeout(() => {
      keepPlace();
      setLang(next);
    });
    return () => clearTimeout(timer);
  }, [next, lang, keepPlace]);

  // Once this one is here, the ones above and below are fetched for Alt and an arrow.
  const settled = lines.complete;
  useEffect(() => {
    if (!settled) return;
    const timer = setTimeout(() => {
      const { jobs, hidden } = getState();
      const list = Object.values(jobs)
        .filter((other) => !hidden.has(other.id) && !isSending(other))
        .sort(newestFirst);
      const here = list.findIndex((other) => other.id === job.id);
      if (here < 0) return;
      for (const other of [list[here - 1], list[here + 1]]) if (other) prefetch(other);
    }, 400);
    return () => clearTimeout(timer);
  }, [settled, job.id]);

  useEffect(() => {
    // Not from a field someone has started typing in while the page was on its way.
    if (!document.activeElement?.closest("input, textarea")) heading.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);

  const onPlay = useCallback(
    (start: number) => {
      if (!audio) return;
      seek(audio, start);
      void audio.play().catch(() => {});
    },
    [audio],
  );

  const close = useCallback(() => {
    audio?.pause();
    setOpen(false);
    setFollow(false);
    document.querySelector<HTMLElement>("[data-play]")?.focus({ preventScroll: true });
  }, [audio]);

  const fail = (cause: unknown) => {
    const { message, hint } = toApiError(cause);
    toast({ title: message, description: hint, tone: "danger" });
  };

  // The screen changes first and goes back if the worker says no.
  const run = async (action: "cancel" | "retry" | "translate") => {
    const before = job;
    const hoped: Partial<Job> =
      action === "cancel"
        ? { status: "cancelled", progress: null }
        : action === "retry"
          ? { status: "queued", progress: null, error: null }
          : { translation: "queued", translationProgress: null, error: null };
    upsert({ ...before, ...hoped });
    try {
      upsert(await api[action](job.id));
    } catch (cause) {
      upsert(before);
      if (action === "translate") setWanted(false);
      fail(cause);
    }
  };

  const remove = () => {
    hide(job.id, true);
    const removed = api.remove(job.id).then(
      () => true,
      (cause) => {
        hide(job.id, false);
        fail(cause);
        return false;
      },
    );
    router.push(HISTORY);
    toast({
      title: "Deleted",
      action: {
        label: "Undo",
        undo: true,
        onClick: async () => {
          if (!(await removed)) return;
          try {
            const restored = await api.restore(job.id);
            // The server may already have announced the removal.
            if (!getState().jobs[job.id]) set((s) => ({ ...s, jobs: { ...s.jobs, [job.id]: restored } }));
            hide(job.id, false);
            router.push(`/t/${job.id}`);
          } catch (cause) {
            fail(cause);
          }
        },
      },
    });
  };

  const [copyMenu, setCopyMenu] = useState(false);
  const [copying, setCopying] = useState(false);
  const secure = useSecure();
  // Over plain HTTP nothing can be waited for after the click, so the pictures come first.
  const pictures = usePictures(job.id, slides ?? 0, job.mediaKey, done && !secure);

  const copy = useCallback(async () => {
    if (slides) {
      const words = slidesText(lines.original);
      if (!words) {
        toast({ title: "There is no text to copy." });
        return;
      }
      setCopied(true);
      try {
        await copyText(words);
      } catch {
        setCopied(false);
        toast({ title: "Could not copy.", description: "Select the text and copy it yourself.", tone: "danger" });
      }
      return;
    }
    setCopied(true);
    try {
      await copyText(plainText(paragraphs, times));
    } catch {
      setCopied(false);
      toast({ title: "Could not copy.", description: "Select the text and copy it yourself.", tone: "danger" });
    }
  }, [slides, lines.original, paragraphs, times, toast]);

  const copyWithImages = async () => {
    if (copying) return;
    const words = slidesText(lines.original);
    const markup = (urls: string[]) => slidesHtml(urls, lines.original);
    let html: string | Promise<string>;
    if (canAwaitCopy()) {
      html = pictures.load().then(markup);
    } else {
      const { ready, failed } = pictures.peek();
      if (!ready) {
        void pictures.load().catch(() => {});
        toast(
          failed
            ? { title: "A picture did not load.", description: "Nothing was copied. Try again in a moment.", tone: "danger" }
            : { title: "Not copied yet.", description: "The pictures are still on their way. Try again in a moment." },
        );
        return;
      }
      html = markup(ready);
    }
    setCopying(true);
    setCopied(false);
    try {
      if ((await copyRich(html, words)) === "all") setCopied(true);
      else toast({ title: "Copied the text only.", description: "The pictures could not be copied. Try again, or export them." });
    } catch {
      toast(
        pictures.peek().failed
          ? { title: "A picture did not load.", description: "Nothing was copied. Try again, or copy the text only.", tone: "danger" }
          : { title: "Could not copy.", description: "Export the images and text instead.", tone: "danger" },
      );
    } finally {
      setCopying(false);
    }
  };

  const copyFiles = async () => {
    if (copying) return;
    setCopying(true);
    setCopied(false);
    const done = await window.insa!.copySlides(job.id).catch(() => false);
    setCopying(false);
    if (done) setCopied(true);
    else toast({ title: "Could not copy the images.", description: "Try again, or export them.", tone: "danger" });
  };

  const save = (format: "txt" | "srt" | "zip", stamped: boolean) => {
    const a = document.createElement("a");
    a.href = api.exportUrl(job.id, format, lang, stamped);
    a.download = "";
    a.click();
  };

  const choose = (value: (typeof LANGUAGES)[number]["value"]) => {
    setWanted(value === "english");
    if (value === "english" && (job.translation === "none" || job.translation === "error")) void run("translate");
  };

  const name = jobName(job);
  const folder = folders.find((f) => f.id === job.folderId);
  const language = languageName(job.language);
  const facts = [
    job.author ? `From ${job.author.startsWith("@") ? job.author : `@${job.author}`}` : job.kind === "file" ? "From a file" : null,
    slides ? slideCount(slides) : null,
    job.duration ? spoken(job.duration) : null,
    foreign && language ? `in ${language}` : null,
    folder ? `in the folder ${folder.name}` : null,
  ].filter(Boolean);

  // Slides are read with a model that comes with the app.
  const getting = !slides && model.transcribe.state === "downloading";
  // Words and number apart: the words are announced, the number is only seen.
  const [stage, amount]: [string, number | null] = running
    ? job.status === "queued"
      ? ["Waiting for its turn", null]
      : getting
        ? ["Downloading the speech model", model.transcribe.progress]
        : job.status === "downloading"
          ? // Until it has arrived, a post may turn out to be slides or a video.
            [slides ? "Getting the slides" : job.url?.includes("/reel") ? "Getting the video" : "Getting the post", job.progress]
          : [slides ? "Reading the slides" : "Listening", job.progress]
    : translating
      ? model.translate.state === "downloading"
        ? ["Downloading the translator", model.translate.progress]
        : ["Translating", job.translationProgress]
      : ["", null];
  const status = (
    <span aria-hidden className="text-sm text-muted tabular-nums">
      {stage} {percent(amount) ?? ""}
    </span>
  );
  // Finishing in front of the reader, the cat stretches, then lies down.
  const cat: MascotState | null = finished
    ? rested
      ? "asleep"
      : "done"
    : !running
      ? null
      : job.status === "queued"
        ? "asleep"
        : job.status === "downloading" || getting
          ? "fetching"
          : "listening";

  const items: MenuItem[] = [
    ...(phone ? [{ label: "Text and theme", icon: "settings" as const, opens: true, onSelect: () => setAa(true) }] : []),
    ...(job.url ? [{ label: "Open original post", icon: "link" as const, onSelect: () => void window.open(job.url!, "_blank", "noopener,noreferrer") }] : []),
    ...(job.caption ? [{ label: caption ? "Hide caption" : "Show caption", icon: "caption" as const, onSelect: () => setCaption(!caption) }] : []),
    folderItem(job),
    { label: "Delete", icon: "trash", danger: true, shortcut: keyLabel("delete"), onSelect: remove },
  ];
  const more = <Menu trigger={<IconButton icon="more" label="More" variant="secondary" />} items={items} />;
  const onTimes = readable && !slides
    ? (on: boolean) => {
        keepPlace();
        setTimes(on);
      }
    : undefined;

  const flip = () => {
    keepPlace();
    setTimes(!times);
  };
  const copyable = slides ? lines.complete : paragraphs.length > 0;
  useShortcut("copy", () => (slides ? setCopyMenu(true) : void copy()), readable && copyable);
  useShortcut("export", () => setExporting(true), readable);
  useShortcut("times", flip, readable && !slides);
  useShortcut("language", () => choose(wanted && job.translation !== "error" ? "original" : "english"), readable && foreign);
  useShortcut("delete", remove);

  const arrive = sawRun ? " arrive" : "";
  const playButton = playable ? (
    <Tooltip content={playing ? "Pause" : "Play"} shortcut={keyLabel("play")}>
      <Button data-play className={tool + arrive} icon={<PlayPauseIcon playing={playing} />} aria-keyshortcuts={ariaKeys("play")} onClick={() => audio && toggle(audio)}>
        <span className="grid">
          <Swap on={playing} off="Play" then="Pause" />
        </span>
      </Button>
    </Tooltip>
  ) : null;
  const exportMenu = (
    <Menu
      align="start"
      open={exporting}
      onOpenChange={setExporting}
      tooltip={{ content: "Export", shortcut: keyLabel("export") }}
      trigger={
        <Button className={tool + arrive} icon="export" aria-keyshortcuts={ariaKeys("export")}>
          Export
        </Button>
      }
      items={
        slides
          ? [
              { label: "Text", onSelect: () => save("txt", false) },
              { label: "Images and text (ZIP)", onSelect: () => save("zip", false) },
            ]
          : [
              { label: "Text", onSelect: () => save("txt", false) },
              { label: "Text with times", onSelect: () => save("txt", true) },
              { label: "Subtitles (SRT)", onSelect: () => save("srt", false) },
            ]
      }
    />
  );
  const copyButton = (
    <Button
      variant="primary"
      className={tool + arrive}
      icon={<CopyIcon done={copied} />}
      loading={copying}
      disabled={!copyable}
      onClick={slides ? undefined : copy}
      aria-keyshortcuts={ariaKeys("copy")}
    >
      <span className="grid">
        <Swap on={copied} off="Copy" then="Copied" />
      </span>
    </Button>
  );
  const languages =
    readable && foreign ? (
      <Tooltip content="Original or English" shortcut={keyLabel("language")}>
        <SegmentedControl
          label="Language"
          aria-keyshortcuts={ariaKeys("language")}
          options={[...LANGUAGES]}
          value={wanted && job.translation !== "error" ? "english" : "original"}
          onValueChange={choose}
          className={"shrink-0 max-sm:w-full" + arrive}
        />
      </Tooltip>
    ) : null;

  return (
    <div className="flex min-h-[calc(100dvh-var(--topbar))] flex-col">
      <main ref={page} className="flex-1 pt-8 pb-16 lg:pt-16">
        <title>{`${name} | insa-url`}</title>
        <div className={`${column} flex items-start gap-4`} style={width}>
          <ViewTransition name={`cover-${job.id}`} share={MORPH} default="none">
            <div className="mt-0.5 shrink-0">
              <Cover job={job} original />
            </div>
          </ViewTransition>
          <div className="min-w-0 flex-1">
            <ViewTransition name={`title-${job.id}`} share={MORPH_TITLE} default="none">
              <h1
                ref={heading}
                tabIndex={-1}
                dir="auto"
                className="line-clamp-4 text-left font-read text-2xl leading-tight [overflow-wrap:anywhere] outline-none focus-visible:outline-none max-sm:text-xl"
              >
                {name}
              </h1>
            </ViewTransition>
            <p className="mt-3 text-sm text-muted tabular-nums">
              {facts.join(", ")}
              {facts.length ? "." : ""}
            </p>
          </div>
        </div>

        <div ref={setStrip} data-strip className={`sticky top-[var(--topbar)] z-30 mt-3 border-b bg-ground ${stuck ? "border-line" : "border-transparent"}`}>
          {/* Held at the top it takes the whole width, and the title joins it. */}
          <div className={`${column} flex h-14 items-center gap-2`} style={{ maxWidth: stuck && !phone ? "none" : columnWidth }}>
            {stuck && !phone ? (
              <p aria-hidden dir="auto" className="min-w-0 flex-1 truncate text-left font-read">
                {name}
              </p>
            ) : null}
            {running ? (
              <>
                <span className="min-w-0 truncate max-sm:flex-1">{status}</span>
                <Button icon="close" onClick={() => run("cancel")}>
                  Cancel
                </Button>
              </>
            ) : readable ? (
              <>
                {slides ? (
                  <Menu
                    align="start"
                    open={copyMenu}
                    onOpenChange={(next) => {
                      setCopyMenu(next);
                      // A head start, so the pictures are likely here by the time one is chosen.
                      if (next) void pictures.load().catch(() => {});
                    }}
                    tooltip={{ content: "Copy the slides", shortcut: keyLabel("copy") }}
                    trigger={copyButton}
                    items={[
                      // Chats take pictures as files, which only the desktop app can copy.
                      ...(window.insa
                        ? [
                            { label: "Images for a chat", icon: "images" as const, onSelect: () => void copyFiles() },
                            { label: "Images and text for a document", icon: "page" as const, onSelect: () => void copyWithImages() },
                          ]
                        : [{ label: "With images", icon: "images" as const, onSelect: () => void copyWithImages() }]),
                      { label: "Text only", icon: "lines", onSelect: () => void copy() },
                    ]}
                  />
                ) : (
                  <Tooltip content="Copy the transcript" shortcut={keyLabel("copy")}>
                    {copyButton}
                  </Tooltip>
                )}
                {phone ? playButton : exportMenu}
                {phone ? exportMenu : playButton}
                {phone ? null : languages}
              </>
            ) : null}
            <div className={`flex shrink-0 gap-2 ${stuck && !phone ? "" : "ml-auto"}`}>
              {phone ? (
                <Reading times={times} onTimes={onTimes} open={aa} onOpenChange={setAa} anchor={<span className="inline-flex">{more}</span>} />
              ) : (
                <>
                  <Reading times={times} onTimes={onTimes} />
                  {more}
                </>
              )}
            </div>
          </div>
          {/* Fills, then closes, when the job is done. */}
          {running || finished ? (
            <div
              aria-hidden
              className={`absolute inset-x-0 -bottom-px h-px origin-left bg-muted transition-[transform,opacity] duration-300 motion-reduce:transition-[opacity] ${running ? "opacity-100" : "opacity-0 delay-300"}`}
              style={{ transform: `scaleX(${running ? (amount ?? 0) : 1})` }}
            />
          ) : null}
        </div>

        <div className={column} style={width}>
          {phone && languages ? <div className="mt-1">{languages}</div> : null}
          <p role="status" className="sr-only">
            {stage}
          </p>

          {job.translation === "error" && job.error ? (
            <p role="alert" className="mt-3 text-sm text-muted">
              <span className="text-danger">{job.error.message}</span> {job.error.hint}
            </p>
          ) : null}
          {caption && job.caption ? (
            <p id="caption" dir="auto" className="mt-4 font-read text-base text-pretty text-muted [overflow-wrap:anywhere] whitespace-pre-wrap">
              {job.caption}
            </p>
          ) : null}

          {/* The gap above the words is always there, so "Translating" moves nothing. */}
          <div className="h-10 pt-2">{translating ? <p>{status}</p> : null}</div>
          <div>
            {job.status === "error" ? (
              <StateMessage state="error" title={job.error?.message ?? "This one did not work."} hint={job.error?.hint}>
                <Button variant="primary" icon="retry" onClick={() => run("retry")}>
                  Try again
                </Button>
              </StateMessage>
            ) : job.status === "cancelled" ? (
              <StateMessage state="asleep" title="You stopped this one.">
                <Button variant="primary" icon="retry" onClick={() => run("retry")}>
                  Try again
                </Button>
              </StateMessage>
            ) : silent ? (
              <StateMessage title="No speech was found in this video.">
                <Button variant="primary" icon="plus" onClick={() => goNew(`/t/${job.id}`, router.push)}>
                  Try another one
                </Button>
              </StateMessage>
            ) : lines.failure ? (
              <StateMessage state="error" title={lines.failure.message} hint={lines.failure.hint}>
                <Button variant="primary" icon="retry" onClick={lines.reload}>
                  Try again
                </Button>
              </StateMessage>
            ) : slides ? (
              <>
                <Slides
                  job={job}
                  count={slides}
                  segments={lines.original}
                  running={running}
                  cat={cat ? <Mascot state={cat} size={72} tail="up" /> : null}
                />
                {cat && !running ? <Mascot state={cat} size={72} tail="up" /> : null}
              </>
            ) : (
              <>
                <Words
                  paragraphs={paragraphs}
                  times={times && done}
                  active={active}
                  playable={playable}
                  lang={lang === "english" ? "en" : (job.language ?? undefined)}
                  dir={lang === "english" ? "auto" : direction(job.language)}
                  onPlay={onPlay}
                  running={running}
                />
                {cat ? <Mascot state={cat} size={72} tail="up" /> : null}
              </>
            )}
          </div>
        </div>
      </main>
      {playable ? (
        <>
          <audio ref={setAudio} src={api.audioUrl(job.id)} preload="metadata" onPlay={() => setOpen(true)} />
          <Player audio={audio} open={open} length={job.duration} follow={follow} onFollow={setFollow} onClose={close} />
        </>
      ) : null}
    </div>
  );
}
