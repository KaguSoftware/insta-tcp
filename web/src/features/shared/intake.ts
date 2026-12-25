import { api, ApiFailure, toApiError } from "@/lib/api";
import { postLinks } from "@/lib/format";
import { getState, SENDING, set, upsert, whenReady } from "@/lib/store";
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
function standIns(items: Pick<Job, "kind" | "url" | "title">[], folderId: string | null) {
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
    mediaKey: "",
    folderId,
    pinnedAt: null,
    usedAt: null,
    note: null,
    screen: "none",
    screenProgress: null,
    screenError: null,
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

/** The chosen folder, unless it has been deleted since. */
const chosen = () => {
  const { target, folders } = getState();
  return folders.some((folder) => folder.id === target) ? target : null;
};

/** Puts links back in the field, ahead of anything typed since. */
const giveBack = (urls: string[]) => [...urls, getState().draft.trim()].filter(Boolean).join("\n");

export interface Added {
  /** The job to open, when exactly one link went in. */
  open: string | null;
  /** Set when that one link was already in the library. */
  existing: Job | null;
  /** How many of several links were already there. */
  repeats: number;
}

export interface AddOptions {
  /** The links did not come from the field, so what is typed there stays. */
  keepDraft?: boolean;
  folderId?: string | null;
}

export async function addLinks(urls: string[], { keepDraft = false, folderId = chosen() }: AddOptions = {}): Promise<Added> {
  const known = urls.filter((url) => postLinks(url).length);
  const withdraw = standIns(
    known.map((url) => ({ kind: url.includes("instagram.com") ? "instagram" : "youtube", url, title: null })),
    folderId,
  );
  set(keepDraft ? { notice: null } : { notice: null, draft: "" });
  try {
    // Just after the app starts, the worker may still be on its way.
    await whenReady();
    const result = await api.create(urls, undefined, folderId);
    withdraw();
    upsert(...result.created, ...result.existing);
    set({ draft: giveBack(result.rejected.map((r) => r.url)), notice: explain(result.rejected, "link") });
    // A link written twice comes back as both; it was not there before.
    const repeats = result.existing.filter((job) => !result.created.some((made) => made.id === job.id));
    if (urls.length > 1) return { open: null, existing: null, repeats: repeats.length };
    const existing = repeats[0] ?? null;
    return { open: existing?.id ?? only(result), existing, repeats: 0 };
  } catch (cause) {
    withdraw();
    const { message, hint } = toApiError(cause);
    set({ draft: giveBack(urls), notice: `${message} ${hint}` });
    return { open: null, existing: null, repeats: 0 };
  }
}

/** A new job for a post the library already has. Returns its id. */
export async function transcribeAgain(url: string): Promise<string | null> {
  const { created, rejected } = await api.create([url], true, chosen());
  if (rejected.length) throw new ApiFailure(rejected[0].error);
  upsert(...created);
  return created[0]?.id ?? null;
}

export async function addFiles(files: File[]): Promise<string | null> {
  if (!files.length) return null;
  const folderId = chosen();
  const withdraw = standIns(files.map((file) => ({ kind: "file", url: null, title: file.name })), folderId);
  set({ notice: null, adding: getState().adding + files.length });
  try {
    await whenReady();
    const result = await api.upload(files, folderId);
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
    set({ notice: "The clipboard could not be read. Click the field and press Ctrl V." });
    return false;
  }
  const links = postLinks(text);
  if (!links.length) {
    set({ notice: "There is no Instagram or YouTube link in the clipboard. Copy a post's or video's link first." });
    return false;
  }
  set({ draft: links.join("\n"), notice: null });
  return true;
}
