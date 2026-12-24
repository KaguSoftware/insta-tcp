"use client";

import { useCallback, useEffect, useRef } from "react";
import { api } from "@/lib/api";

async function dataUrl(url: string): Promise<string> {
  const response = await fetch(url);
  const blob = response.ok ? await response.blob() : null;
  if (!blob?.size || !blob.type.startsWith("image/")) throw new Error("A picture did not load.");
  return new Promise((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done(reader.result as string);
    reader.onerror = () => fail(reader.error);
    reader.readAsDataURL(blob);
  });
}

export interface Pictures {
  /** Data URLs, once every one of them is here. */
  ready: string[] | null;
  loading: Promise<string[]> | null;
  /** The last try did not get them all. */
  failed: boolean;
}

/**
 * Every slide's picture as a data URL, so a copy still has them when pasted elsewhere.
 * `early` fetches them before they are asked for.
 */
export function usePictures(id: string, count: number, v: string, early: boolean) {
  const held = useRef<Pictures>({ ready: null, loading: null, failed: false });

  /** Starts fetching, unless that is already done or under way. */
  const load = useCallback((): Promise<string[]> => {
    const now = held.current;
    if (now.loading) return now.loading;
    const loading = Promise.all(Array.from({ length: count }, (_, i) => dataUrl(api.slideUrl(id, i + 1, v))));
    const next: Pictures = { ready: null, loading, failed: false };
    held.current = next;
    loading.then(
      (ready) => {
        next.ready = ready;
      },
      () => {
        // The next call tries again.
        next.failed = true;
        next.loading = null;
      },
    );
    return loading;
  }, [id, count, v]);

  useEffect(() => {
    held.current = { ready: null, loading: null, failed: false };
  }, [id, count, v]);

  useEffect(() => {
    if (early && count) load().catch(() => {});
  }, [early, count, load]);

  return { load, peek: () => held.current };
}
