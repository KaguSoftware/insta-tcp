"use client";

import { useSyncExternalStore } from "react";

function watch(query: string) {
  return (changed: () => void) => {
    const list = matchMedia(query);
    list.addEventListener("change", changed);
    return () => list.removeEventListener("change", changed);
  };
}

const WIDE = "(min-width: 64rem)";
const ROOMY = "(min-width: 40rem)";
const wideChanges = watch(WIDE);
const roomyChanges = watch(ROOMY);
const never = () => () => {};

/** The sidebar is showing. */
export const useWide = () => useSyncExternalStore(wideChanges, () => matchMedia(WIDE).matches, () => false);
export const useRoomy = () => useSyncExternalStore(roomyChanges, () => matchMedia(ROOMY).matches, () => false);
/** False on a phone reaching the PC over plain HTTP, where the clipboard cannot be read. */
export const useSecure = () => useSyncExternalStore(never, () => window.isSecureContext, () => true);
