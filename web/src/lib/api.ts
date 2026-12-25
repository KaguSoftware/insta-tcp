import type { ApiError, ClaudeAccess, CreateResult, Folder, FoundHighlight, Highlight, Job, JobList, NewHighlight, Selection, Stats, Transcript, TranscriptLang, Update } from "./types";

export class ApiFailure extends Error {
  readonly error: ApiError;
  constructor(error: ApiError) {
    super(error.message);
    this.error = error;
  }
}

export function toApiError(cause: unknown): ApiError {
  return cause instanceof ApiFailure
    ? cause.error
    : { code: "network", message: "Could not reach the app.", hint: "Check that it is still running, then try again." };
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.method && init.method !== "GET") headers.set("X-Insa", "1");
  let response: Response;
  try {
    response = await fetch(`/api${path}`, { ...init, headers, cache: "no-store" });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
    throw new ApiFailure(toApiError(cause));
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: ApiError } | null;
    throw new ApiFailure(body?.error ?? { code: "internal", message: "Something went wrong.", hint: "Try again." });
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

const post = <T>(path: string, body?: unknown) =>
  request<T>(path, {
    method: "POST",
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });

const send = <T>(method: string, path: string, body: unknown) =>
  request<T>(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

const job = (id: string) => `/jobs/${encodeURIComponent(id)}`;

/** Phone access (CONTRACT.md). Managed from the PC only: a phone gets 403. */
export interface Remote {
  enabled: boolean;
  address: string | null;
  addresses: { address: string; label: string }[];
  port: number;
  devices: { id: string; name: string; pairedAt: string; lastSeenAt: string }[];
  /** Why a phone will probably not get through on this network. */
  warning: ApiError | null;
  /** The first look for such a reason is still running. */
  checking: boolean;
  error: ApiError | null;
}

export const api = {
  remote: () => request<Remote>("/remote"),
  setRemote: (enabled: boolean, address?: string) =>
    request<Remote>("/remote", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled, address }),
    }),
  pairingCode: () => post<{ url: string; expiresAt: string }>("/remote/code"),
  removeDevice: (id: string) => request<Remote>(`/remote/devices/${encodeURIComponent(id)}`, { method: "DELETE" }),
  stats: (signal?: AbortSignal) => request<Stats>("/stats", { signal }),
  update: () => request<Update>("/update"),
  setAutoUpdate: (auto: boolean) =>
    request<Update>("/update", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ auto }) }),
  checkUpdate: () => post<Update>("/update/check"),
  installUpdate: () => post<Update>("/update/install"),
  list(q: string, offset: number, signal?: AbortSignal, used?: boolean) {
    const query = new URLSearchParams({ limit: "50", offset: String(offset) });
    if (q) query.set("q", q);
    if (used !== undefined) query.set("used", used ? "1" : "0");
    return request<JobList>(`/jobs?${query}`, { signal });
  },
  /** What is directly in a folder, a large page at a time. "none" is what is in no folder. */
  listFolder: (id: string, offset: number, signal?: AbortSignal) => request<JobList>(`/jobs?limit=200&offset=${offset}&folder=${encodeURIComponent(id)}`, { signal }),
  listPinned: (signal?: AbortSignal) => request<JobList>("/jobs?limit=200&pinned=1", { signal }),
  listUnused: (offset: number, signal?: AbortSignal) => request<JobList>(`/jobs?limit=200&offset=${offset}&used=0`, { signal }),
  mark: (id: string, change: { pinned?: boolean; used?: boolean; note?: string | null }) => send<Job>("PATCH", job(id), change),
  batch: (
    ids: string[],
    change: { action: "folder"; folderId: string | null } | { action: "used"; used: boolean } | { action: "delete" | "restore" },
  ) => post<{ jobs: Job[] }>("/jobs/batch", { ids, ...change }),
  /** The finished ones of a selection as one text. */
  text: (selection: Selection) => post<{ text: string; count: number }>("/text", selection),
  /** An address that answers once with a ZIP of the selection. */
  bundle: (selection: Selection) => post<{ path: string }>("/bundle", selection),
  readScreen: (id: string) => post<Job>(`${job(id)}/screen`),
  highlights(find: { job?: string; q?: string; offset?: number }, signal?: AbortSignal) {
    const query = new URLSearchParams({ limit: "100", offset: String(find.offset ?? 0) });
    if (find.job) query.set("job", find.job);
    if (find.q) query.set("q", find.q);
    return request<{ highlights: FoundHighlight[]; total: number }>(`/highlights?${query}`, { signal });
  },
  addHighlight: (id: string, highlight: NewHighlight) => post<Highlight>(`${job(id)}/highlights`, highlight),
  noteHighlight: (id: string, note: string | null) => send<Highlight>("PATCH", `/highlights/${encodeURIComponent(id)}`, { note }),
  removeHighlight: (id: string) => request<void>(`/highlights/${encodeURIComponent(id)}`, { method: "DELETE" }),
  claude: () => request<ClaudeAccess>("/claude"),
  setClaude: (enabled: boolean) => send<ClaudeAccess>("PUT", "/claude", { enabled }),
  /** Only answers on a phone. */
  phoneShare: () => request<{ enabled: boolean; url: string }>("/phone/share"),
  newPhoneShare: () => post<{ url: string; token: string }>("/phone/share"),
  removePhoneShare: () => request<{ enabled: boolean; url: string }>("/phone/share", { method: "DELETE" }),
  putInFolder: (id: string, folderId: string | null) => send<Job>("PUT", `${job(id)}/folder`, { folderId }),
  createFolder: (name: string, parentId: string | null) => send<Folder>("POST", "/folders", { name, parentId }),
  changeFolder: (id: string, change: Partial<Pick<Folder, "name" | "parentId">>) => send<Folder>("PATCH", `/folders/${encodeURIComponent(id)}`, change),
  removeFolder: (id: string) => request<void>(`/folders/${encodeURIComponent(id)}`, { method: "DELETE" }),
  /** A post already in the library is not fetched twice, unless `again`. */
  create: (urls: string[], again?: boolean, folderId?: string | null) => post<CreateResult>("/jobs", { urls, again, folderId }),
  upload(files: File[], folderId?: string | null) {
    const body = new FormData();
    if (folderId) body.append("folder", folderId);
    for (const file of files) body.append("files", file);
    return request<CreateResult>("/jobs/upload", { method: "POST", body });
  },
  get: (id: string) => request<Job>(job(id)),
  transcript: (id: string) => request<Transcript>(`${job(id)}/transcript`),
  cancel: (id: string) => post<Job>(`${job(id)}/cancel`),
  retry: (id: string) => post<Job>(`${job(id)}/retry`),
  translate: (id: string) => post<Job>(`${job(id)}/translate`),
  remove: (id: string) => request<void>(job(id), { method: "DELETE" }),
  restore: (id: string) => post<Job>(`${job(id)}/restore`),
  audioUrl: (id: string) => `/api${job(id)}/audio`,
  // `v` is the job's mediaKey: with it the browser may keep a picture for good.
  coverUrl: (id: string, v: string, small = false) => `/api${job(id)}/thumbnail?v=${encodeURIComponent(v)}${small ? "&size=small" : ""}`,
  /** Slides are counted from 1. */
  slideUrl: (id: string, n: number, v: string) => `/api${job(id)}/slides/${n}?v=${encodeURIComponent(v)}`,
  exportUrl: (id: string, format: "txt" | "srt" | "zip", lang: TranscriptLang, times: boolean) =>
    `/api${job(id)}/export?format=${format}&lang=${lang}&timestamps=${times ? 1 : 0}`,
};
