import { api, toApiError } from "@/lib/api";
import { instagramLinks } from "@/lib/format";
import { getState, SENDING, set, upsert } from "@/lib/store";
import type { CreateResult, Job } from "@/lib/types";

function explain(rejected: CreateResult["rejected"], noun: string): string | null {
  if (!rejected.length) return null;
  const { url, error } = rejected[0];
  const first = `${error.message} ${error.hint}`;
  if (noun === "file") {
    return rejected.length > 1 ? `${rejected.length} files could not be used. ${url}: ${first}` : `${url}: ${first}`;
  }
  return rejected.length > 1 ? `${rejected.length} links could not be used. ${first}` : first;
}

/** Each returns the id to open when exactly one thing went in cleanly. */
function only({ created, rejected }: CreateResult): string | null {
  return created.length === 1 && !rejected.length ? created[0].id : null;
}

let sent = 0;
/** Puts waiting rows in the library before the server answers. Returns how to take them out. */
function standIns(items: Pick<Job, "kind" | "url" | "title">[]) {
  const now = new Date().toISOString();
  const rows: Job[] = items.map((item) => ({
    ...item,
    id: `${SENDING}${++sent}`,
    slides: null,
    itemIndex: null,
    itemCount: null,
    status: "queued",
    progress: null,
    author: null,
    caption: null,
    duration: null,
    hasThumbnail: false,
    hasAudio: false,
    language: null,
    device: null,
    translation: "none",
    translationProgress: null,
    error: null,
    createdAt: now,
    updatedAt: now,
  }));
  upsert(...rows);
  return () =>
    set((s) => ({ ...s, jobs: Object.fromEntries(Object.entries(s.jobs).filter(([id]) => !rows.some((row) => row.id === id))) }));
}

/** Puts links back in the field, ahead of anything typed since. */
const giveBack = (urls: string[]) => [...urls, getState().draft.trim()].filter(Boolean).join("\n");

export async function addLinks(urls: string[]): Promise<string | null> {
  const withdraw = standIns(urls.filter((url) => instagramLinks(url).length).map((url) => ({ kind: "instagram", url, title: null })));
  set({ notice: null, draft: "" });
  try {
    const result = await api.create(urls);
    withdraw();
    upsert(...result.created);
    set({ draft: giveBack(result.rejected.map((r) => r.url)), notice: explain(result.rejected, "link") });
    return only(result);
  } catch (cause) {
    withdraw();
    const { message, hint } = toApiError(cause);
    set({ draft: giveBack(urls), notice: `${message} ${hint}` });
    return null;
  }
}

export async function addFiles(files: File[]): Promise<string | null> {
  if (!files.length) return null;
  const withdraw = standIns(files.map((file) => ({ kind: "file", url: null, title: file.name })));
  set({ notice: null, adding: getState().adding + files.length });
  try {
    const result = await api.upload(files);
    withdraw();
    upsert(...result.created);
    set({ notice: explain(result.rejected, "file") });
    return only(result);
  } catch (cause) {
    withdraw();
    const { message, hint } = toApiError(cause);
    set({ notice: `${message} ${hint}` });
    return null;
  } finally {
    set({ adding: Math.max(0, getState().adding - files.length) });
  }
}

/** One click from a copied link to a filled field. Says why when it cannot. */
export async function pasteLink(): Promise<boolean> {
  let text: string;
  try {
    text = await navigator.clipboard.readText();
  } catch {
    set({ notice: "The browser would not share the clipboard. Click the field and press Ctrl V." });
    return false;
  }
  const links = instagramLinks(text);
  if (!links.length) {
    set({ notice: "There is no Instagram link in the clipboard. Copy a post's link first." });
    return false;
  }
  set({ draft: links.join("\n"), notice: null });
  return true;
}
