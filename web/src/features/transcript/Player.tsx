"use client";

import { useEffect, useRef } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { PlayPauseIcon } from "@/components/icons";
import { Button, IconButton, Slider, spring, Tooltip } from "@/components/ui";
import { clock } from "@/lib/format";
import { ariaKeys, keyLabel, useShortcut } from "../shared/shortcuts";
import { nextSpeed, seek, toggle, useAudio } from "./audio";

const SPEEDS = [1, 1.25, 1.5, 2, 0.75];

/**
 * A strip docked under the text. It takes its own room at the end of the page,
 * and owns the playback keys even while closed.
 */
export function Player({
  audio,
  open,
  length,
  follow,
  onFollow,
  onClose,
}: {
  audio: HTMLAudioElement | null;
  open: boolean;
  length: number | null;
  follow: boolean;
  onFollow: (next: boolean) => void;
  onClose: () => void;
}) {
  const playing = useAudio(audio, (a) => !a.paused, false);
  const time = useAudio(audio, (a) => Math.floor(a.currentTime * 4) / 4, 0);
  const duration = useAudio(audio, (a) => (Number.isFinite(a.duration) ? a.duration : 0), 0) || length || 0;
  const rate = useAudio(audio, (a) => a.playbackRate, 1);
  const strip = useRef<HTMLDivElement>(null);
  const skip = (by: number) => {
    if (audio) seek(audio, audio.currentTime + by);
  };
  const reduced = useReducedMotion();
  const away = reduced ? { opacity: 0 } : { y: "100%" };

  useShortcut("play", () => {
    if (audio) toggle(audio);
  }, Boolean(audio));
  useShortcut("back", () => skip(-5), open);
  useShortcut("forward", () => skip(5), open);
  useShortcut("close", onClose, open);
  useShortcut("follow", () => onFollow(!follow), open);

  // Toasts read this to stay above the strip.
  useEffect(() => {
    const node = strip.current;
    if (!open || !node) return;
    const root = document.documentElement.style;
    const size = new ResizeObserver(() => root.setProperty("--dock", `${node.offsetHeight}px`));
    size.observe(node);
    return () => {
      size.disconnect();
      root.removeProperty("--dock");
    };
  }, [open]);

  return (
    <AnimatePresence initial={false}>
      {open ? (
        // The outer box holds the place and clips; the inner one travels, so the page never grows.
        <motion.div
          key="player"
          ref={strip}
          role="group"
          aria-label="Player"
          initial="away"
          animate="here"
          exit="away"
          variants={{ away: { boxShadow: "none" }, here: { boxShadow: "var(--lift)" } }}
          className="sticky bottom-0 z-40 overflow-clip"
        >
          <motion.div
            variants={{ away, here: { y: 0, opacity: 1 } }}
            transition={reduced ? { duration: 0.2 } : spring.settle}
            className="@container border-t border-line bg-surface pt-2 pr-[max(0.75rem,env(safe-area-inset-right))] pb-[max(0.5rem,env(safe-area-inset-bottom))] pl-[max(0.75rem,env(safe-area-inset-left))]"
          >
        {/* Two rows where it is narrow, one where it is not. */}
        <div className="mx-auto flex max-w-3xl flex-col gap-2 @xl:flex-row @xl:items-center">
          <div className="flex items-center gap-3 @xl:contents">
            <IconButton
              className="@xl:order-1"
              variant="secondary"
              icon={<PlayPauseIcon playing={playing} />}
              label={playing ? "Pause" : "Play"}
              shortcut={keyLabel("play")} aria-keyshortcuts={ariaKeys("play")}
              onClick={() => audio && toggle(audio)}
            />
            <Slider
              label="Position"
              className="min-w-0 flex-1 @xl:order-5"
              max={duration || 1}
              step={0.1}
              value={Math.min(time, duration || 1)}
              onValueChange={(value) => audio && seek(audio, value)}
              formatValue={clock}
            />
            <span className="shrink-0 text-right text-sm text-muted tabular-nums @xl:order-4" style={{ minWidth: `${clock(duration).length}ch` }}>
              {clock(time)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 @xl:contents">
            <IconButton className="@xl:order-2" icon="back5" label="Back 5 seconds" shortcut={keyLabel("back")} aria-keyshortcuts={ariaKeys("back")} onClick={() => skip(-5)} />
            <IconButton className="@xl:order-3" icon="forward5" label="Forward 5 seconds" shortcut={keyLabel("forward")} aria-keyshortcuts={ariaKeys("forward")} onClick={() => skip(5)} />
            <Button className="w-14 px-0! tabular-nums @xl:order-6" aria-label={`Speed ${rate} times`} onClick={() => audio && nextSpeed(audio, SPEEDS)}>
              {rate}×
            </Button>
            <Tooltip content="Follow along" shortcut={keyLabel("follow")}>
              <Button
                className="px-3! text-sm! aria-pressed:bg-action aria-pressed:text-on-action @xl:order-7"
                aria-pressed={follow}
                aria-keyshortcuts={ariaKeys("follow")}
                onClick={() => onFollow(!follow)}
              >
                Follow along
              </Button>
            </Tooltip>
            <IconButton className="@xl:order-8" icon="close" label="Close player" shortcut={keyLabel("close")} aria-keyshortcuts={ariaKeys("close")} onClick={onClose} />
          </div>
        </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
