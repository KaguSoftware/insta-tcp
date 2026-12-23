"use client";

import { useCallback, useSyncExternalStore } from "react";

const EVENTS = ["play", "pause", "timeupdate", "seeked", "loadedmetadata", "durationchange", "ratechange", "ended", "emptied"];

/** Reads one value from the audio element and re-renders only when it changes. */
export function useAudio<T extends string | number | boolean>(audio: HTMLAudioElement | null, read: (a: HTMLAudioElement) => T, fallback: T): T {
  const subscribe = useCallback(
    (changed: () => void) => {
      if (!audio) return () => {};
      let frame = 0;
      const tick = () => {
        changed();
        frame = audio.paused ? 0 : requestAnimationFrame(tick);
      };
      const on = () => {
        cancelAnimationFrame(frame);
        tick();
      };
      for (const name of EVENTS) audio.addEventListener(name, on);
      return () => {
        cancelAnimationFrame(frame);
        for (const name of EVENTS) audio.removeEventListener(name, on);
      };
    },
    [audio],
  );
  return useSyncExternalStore(
    subscribe,
    () => (audio ? read(audio) : fallback),
    () => fallback,
  );
}

export function seek(audio: HTMLAudioElement, to: number) {
  const end = Number.isFinite(audio.duration) ? audio.duration : Infinity;
  audio.currentTime = Math.min(end, Math.max(0, to));
}

export function toggle(audio: HTMLAudioElement) {
  if (audio.paused) void audio.play().catch(() => {});
  else audio.pause();
}

export function nextSpeed(audio: HTMLAudioElement, speeds: readonly number[]) {
  const next = speeds[(speeds.indexOf(audio.playbackRate) + 1) % speeds.length];
  audio.defaultPlaybackRate = next;
  audio.playbackRate = next;
}
