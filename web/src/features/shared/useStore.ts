"use client";

import { useSyncExternalStore } from "react";
import { getServerState, getState, subscribe, type State } from "@/lib/store";

/** The selector must return something already in the state, or a primitive. */
export function useStore<T>(select: (state: State) => T): T {
  return useSyncExternalStore(
    subscribe,
    () => select(getState()),
    () => select(getServerState()),
  );
}
