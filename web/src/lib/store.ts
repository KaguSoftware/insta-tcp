// What the server has told us, kept outside React. One event stream feeds it.
import type { Folder, Job, ModelName, ModelState, Segment, ServerEvents, TextLang, Update } from "./types";

export interface Model {
  state: ModelState;
  progress: number | null;
}

/** What the folder dialog is open for. */
export type FolderPanel =
  | { mode: "put"; jobs: Job[]; onDone?: () => void }
  | { mode: "new"; parentId: string | null }
  /** Choosing where the next links and files go. */
  | { mode: "target" }
  | { mode: "rename" | "move" | "delete"; folder: Folder };

export interface State {
  /** True once a snapshot has arrived. */
  ready: boolean;
  /** Set only after the stream has been down for a few seconds. */
  lost: boolean;
  jobs: Readonly<Record<string, Job>>;
  folders: readonly Folder[];
  /** Goes up with every snapshot: what was fetched before one may be out of date. */
  epoch: number;
  /** Goes up for a job whenever its highlights change. */
  highlights: Readonly<Record<string, number>>;
  /** Deleted here, waiting out the undo window. */
  hidden: ReadonlySet<string>;
  model: Readonly<Record<ModelName, Model>>;
  /** Lines heard so far, by `${jobId}:${lang}`. */
  live: Readonly<Record<string, readonly Segment[]>>;
  /** What is typed in the home field. */
  draft: string;
  /** The line under the field. */
  notice: string | null;
  /** The folder new links and files go into. Null for none. */
  target: string | null;
  /** Files on their way to the worker. */
  adding: number;
  /** Search text, shared by the sidebar and the History page. */
  query: string;
  /** The menu drawer, below 1024px. */
  drawer: boolean;
  /** Which of the app's own dialogs is open. */
  panel: "shortcuts" | "phone" | null;
  folderPanel: FolderPanel | null;
  /** Whether phone access can be managed from here: only on the PC itself. */
  remote: "unknown" | "yes" | "no";
  /** Null until known, and always on a phone. */
  update: Update | null;
}

const unknown: Model = { state: "ready", progress: null };

export const initial: State = {
  ready: false,
  lost: false,
  jobs: {},
  folders: [],
  epoch: 0,
  highlights: {},
  hidden: new Set(),
  model: { transcribe: unknown, translate: unknown },
  live: {},
  draft: "",
  notice: null,
  adding: 0,
  target: null,
  query: "",
  drawer: false,
  panel: null,
  folderPanel: null,
  remote: "unknown",
  update: null,
};

let state = initial;
const listeners = new Set<() => void>();

export const getState = () => state;
export const getServerState = () => initial;

const observers = new Set<(next: State, before: State) => void>();

export function set(next: Partial<State> | ((s: State) => State)) {
  const value = typeof next === "function" ? next(state) : { ...state, ...next };
  if (value === state) return;
  const before = state;
  state = value;
  // Ahead of the page, so what is drawn next is never drawn from something outdated.
  for (const observer of observers) observer(state, before);
  for (const listener of listeners) listener();
}

/** Watches every change without opening the event stream. Returns an undo. */
export function observe(observer: (next: State, before: State) => void) {
  observers.add(observer);
  return () => {
    observers.delete(observer);
  };
}

export function subscribe(listener: () => void) {
  listeners.add(listener);
  connect();
  return () => {
    listeners.delete(listener);
  };
}

/** Rows shown before the server has answered. Their ids are only ours. */
export const SENDING = "sending-";
export const isSending = (job: Job) => job.id.startsWith(SENDING);

const INSTAGRAM = /instagram\.com\/(?:[\w.]+\/)?(?:reels?|p|tv)\/([\w-]+)/i;
const YOUTUBE = /(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:shorts\/|live\/|embed\/|watch\?(?:[^#\s]*&)?v=))([\w-]{11})(?![\w-])/i;

/** What names a post or video, however its address was written. Null for anything else. */
export function shortcode(url: string | null): string | null {
  return url?.match(INSTAGRAM)?.[1] ?? url?.match(YOUTUBE)?.[1] ?? null;
}

export const liveKey = (jobId: string, lang: TextLang) => `${jobId}:${lang}`;

function without<T>(record: Readonly<Record<string, T>>, ...keys: string[]) {
  if (!keys.some((key) => key in record)) return record;
  const copy = { ...record };
  for (const key of keys) delete copy[key];
  return copy;
}

/** Adds or updates a job. An older copy never replaces a newer one. */
export function withJob(s: State, job: Job): State {
  const old = s.jobs[job.id];
  if (old && old.updatedAt > job.updatedAt) return s;
  let live = s.live;
  // A run that starts over, or a translation asked for again, is heard afresh.
  if (job.status === "queued" || (job.status === "downloading" && old?.status !== "downloading")) {
    live = without(live, liveKey(job.id, "original"), liveKey(job.id, "english"), liveKey(job.id, "screen"));
  } else if (job.translation === "queued" && old?.translation !== "queued") {
    live = without(live, liveKey(job.id, "english"));
  }
  if (job.screen === "queued" && old?.screen !== "queued") live = without(live, liveKey(job.id, "screen"));
  let jobs = s.jobs;
  // The real job can arrive on the stream before the request returns.
  if (!old) {
    const code = shortcode(job.url);
    const stand = code && Object.values(jobs).find((j) => isSending(j) && shortcode(j.url) === code);
    if (stand) jobs = without(jobs, stand.id);
  }
  return { ...s, live, jobs: { ...jobs, [job.id]: job } };
}

export function withEvent<K extends keyof ServerEvents>(s: State, name: K, data: ServerEvents[K]): State {
  switch (name) {
    case "snapshot": {
      const { jobs, folders, model, live } = data as ServerEvents["snapshot"];
      return {
        ...s,
        ready: true,
        lost: false,
        folders,
        epoch: s.epoch + 1,
        // What is still on its way out stays on screen through a reconnect.
        jobs: Object.fromEntries([...Object.values(s.jobs).filter(isSending), ...jobs].map((job) => [job.id, job])),
        model: {
          transcribe: { state: model.transcribe, progress: null },
          translate: { state: model.translate, progress: null },
        },
        live: live ? { ...s.live, [liveKey(live.jobId, live.lang)]: live.segments } : s.live,
      };
    }
    case "job":
      return withJob(s, data as Job);
    case "segment": {
      const { jobId, lang, segment } = data as ServerEvents["segment"];
      const key = liveKey(jobId, lang);
      const lines = s.live[key] ?? [];
      // An id at or below the last one means the run started over on the CPU.
      const last = lines.at(-1);
      const next = last && last.id >= segment.id ? [...lines.filter((line) => line.id < segment.id), segment] : [...lines, segment];
      return { ...s, live: { ...s.live, [key]: next } };
    }
    case "removed": {
      const { id } = data as ServerEvents["removed"];
      return {
        ...s,
        jobs: without(s.jobs, id),
        live: without(s.live, liveKey(id, "original"), liveKey(id, "english"), liveKey(id, "screen")),
      };
    }
    case "highlights": {
      const { jobId } = data as ServerEvents["highlights"];
      return { ...s, highlights: { ...s.highlights, [jobId]: (s.highlights[jobId] ?? 0) + 1 } };
    }
    case "folders": {
      const { folders, moved } = data as ServerEvents["folders"];
      const jobs = moved
        ? Object.fromEntries(Object.entries(s.jobs).map(([id, job]) => [id, job.folderId === moved.from ? { ...job, folderId: moved.to } : job]))
        : s.jobs;
      return { ...s, folders, jobs };
    }
    case "model": {
      const { name: which, state: value, progress } = data as ServerEvents["model"];
      return { ...s, model: { ...s.model, [which]: { state: value, progress } } };
    }
    default:
      return s;
  }
}

export function upsert(...jobs: Job[]) {
  set((s) => jobs.reduce(withJob, s));
}

export function hide(ids: string | readonly string[], hidden: boolean) {
  set((s) => {
    const next = new Set(s.hidden);
    for (const id of typeof ids === "string" ? [ids] : ids) {
      if (hidden) next.add(id);
      else next.delete(id);
    }
    return { ...s, hidden: next };
  });
}

/** Newest first, carousel items in order. */
export function newestFirst(a: Job, b: Job): number {
  return b.createdAt.localeCompare(a.createdAt) || (a.itemIndex ?? 0) - (b.itemIndex ?? 0);
}

/**
 * A list asked of the server, kept current: what the page knows now wins over the fetched copy.
 * `live` must already be without hidden jobs.
 */
export function merged(live: readonly Job[], found: readonly Job[] | null, hidden: ReadonlySet<string>, keep: (job: Job) => boolean): Job[] {
  const known = new Set(live.map((job) => job.id));
  const older = (found ?? []).filter((job) => !known.has(job.id) && !hidden.has(job.id));
  return [...live, ...older].filter(keep).sort(newestFirst);
}

/** How long a first connection may take before it counts as trouble: the worker may still be starting. */
const STARTING = 10_000;

/** How long to wait before trying again: soon at first, then less and less often. */
export function retryDelay(attempt: number, opened: boolean, since: number): number {
  return Math.min(!opened && since < STARTING ? 1000 : 8000, 150 * 1.6 ** attempt);
}

/** Settles once the first snapshot is here, or after `limit` so a request can say what is wrong. */
export function whenReady(limit = 15_000): Promise<void> {
  if (state.ready || !source) return Promise.resolve();
  return new Promise((done) => {
    const finish = () => {
      stop();
      clearTimeout(timer);
      done();
    };
    const stop = observe((next) => next.ready && finish());
    const timer = setTimeout(finish, limit);
  });
}

let source: EventSource | null = null;
let attempts = 0;
let lostTimer: ReturnType<typeof setTimeout> | undefined;
let opened = false;
let started: number | null = null;

/** How long events are gathered. Changing many entries at once sends one for each, and the page would draw for each. */
const GATHER = 16;
let gathered: ((s: State) => State)[] = [];
let gathering: ReturnType<typeof setTimeout> | undefined;

function apply() {
  clearTimeout(gathering);
  gathering = undefined;
  const steps = gathered;
  gathered = [];
  if (steps.length) set((s) => steps.reduce((now, step) => step(now), s));
}

const EVENTS = ["snapshot", "job", "segment", "removed", "highlights", "folders", "model"] as const;

function connect() {
  if (source || typeof EventSource === "undefined") return;
  source = new EventSource("/api/events");
  started ??= Date.now();
  const lose = () => (lostTimer ??= setTimeout(() => set({ lost: true }), opened ? 3000 : STARTING));
  lose();
  source.onopen = () => {
    opened = true;
    attempts = 0;
    clearTimeout(lostTimer);
    lostTimer = undefined;
    set({ lost: false });
  };
  for (const name of EVENTS) {
    source.addEventListener(name, (event) => {
      const data = JSON.parse((event as MessageEvent<string>).data);
      gathered.push((s) => withEvent(s, name, data));
      if (name === "snapshot") apply();
      else gathering ??= setTimeout(apply, GATHER);
    });
  }
  source.onerror = () => {
    source?.close();
    lose();
    // Stays non-null while waiting, so subscribers do not open a second one.
    setTimeout(() => {
      source = null;
      connect();
    }, retryDelay(attempts++, opened, Date.now() - started!));
  };
}
