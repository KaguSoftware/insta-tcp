// Mirrors CONTRACT.md. Change the contract first, then this file.
export type JobStatus =
  | "queued"
  | "downloading"
  | "transcribing"
  | "done"
  | "error"
  | "cancelled";
export type SourceKind = "instagram" | "file";
export type TranslationStatus = "none" | "queued" | "running" | "done" | "error";
export type TranscriptLang = "original" | "english";
export type ModelState = "missing" | "downloading" | "ready";
export type ModelName = "transcribe" | "translate";

export type ErrorCode =
  | "invalid_url"
  | "unsupported_url"
  | "image_only"
  | "no_audio"
  | "private_or_removed"
  | "rate_limited"
  | "extractor_outdated"
  | "network"
  | "unsupported_file"
  | "file_too_large"
  | "model_download_failed"
  | "transcription_failed"
  | "not_found"
  | "not_ready"
  | "bad_request"
  | "busy"
  | "update_failed"
  | "forbidden"
  | "internal";

export interface ApiError {
  code: ErrorCode;
  message: string;
  hint: string;
}

export interface Job {
  id: string;
  kind: SourceKind;
  url: string | null;
  /** How many pictures, for a job made of pictures; null for sound. */
  slides: number | null;
  itemIndex: number | null;
  itemCount: number | null;
  status: JobStatus;
  progress: number | null;
  title: string | null;
  author: string | null;
  caption: string | null;
  duration: number | null;
  hasThumbnail: boolean;
  hasAudio: boolean;
  /** Changes whenever the job's files do. Goes on picture addresses as `v`. */
  mediaKey: string;
  /** The folder it is in; at most one. */
  folderId: string | null;
  language: string | null;
  device: "cuda" | "cpu" | null;
  translation: TranslationStatus;
  translationProgress: number | null;
  error: ApiError | null;
  createdAt: string;
  updatedAt: string;
}

/** Holds transcripts and other folders. */
export interface Folder {
  id: string;
  name: string;
  /** Null at the top level. */
  parentId: string | null;
}

export interface Word {
  start: number;
  end: number;
  text: string;
}

export interface Segment {
  id: number;
  start: number;
  end: number;
  text: string;
  words: Word[];
}

export interface Transcript {
  jobId: string;
  language: string | null;
  original: Segment[];
  english: Segment[] | null;
}

export interface CreateResult {
  created: Job[];
  /** Already in the library, so nothing new was started. */
  existing: Job[];
  rejected: { url: string; error: ApiError }[];
}

export interface JobList {
  jobs: Job[];
  total: number;
}

/** Totals over the whole library, not only what this page has loaded. */
export interface Stats {
  transcripts: number;
  seconds: number;
  lastWeek: number;
  running: number;
}

/** Updates (CONTRACT.md). Managed from the PC only: a phone gets 403. */
export interface Update {
  /** False in a development copy. */
  supported: boolean;
  auto: boolean;
  version: string;
  latest: string | null;
  state: "idle" | "checking" | "downloading" | "ready" | "installing";
  progress: number | null;
  checkedAt: string | null;
  error: ApiError | null;
}

export interface DesktopSettings {
  /** Closing the window keeps the app in the tray or menu bar. */
  closeToTray: boolean;
  openAtLogin: boolean;
}

/** What the desktop window offers the page (CONTRACT.md). Undefined in a browser and on a phone. */
export interface Desktop {
  platform: "win" | "mac";
  settings(): Promise<DesktopSettings>;
  setSettings(next: Partial<DesktopSettings>): Promise<DesktopSettings>;
  setTheme(theme: "dark" | "light"): void;
  /** Called when the shell wants the page to go somewhere. Returns an undo. */
  onOpen(go: (path: string) => void): () => void;
  /** Copies the slides' picture files. False when that did not work. */
  copySlides(id: string): Promise<boolean>;
}

declare global {
  interface Window {
    insa?: Desktop;
  }
}

export type ModelStates = Record<ModelName, ModelState>;

export interface Health {
  ok: boolean;
  version: string;
  ytDlpVersion: string;
  model: ModelStates;
}

export interface ServerEvents {
  snapshot: {
    jobs: Job[];
    folders: Folder[];
    model: ModelStates;
    live: { jobId: string; lang: TranscriptLang; segments: Segment[] } | null;
  };
  job: Job;
  segment: { jobId: string; lang: TranscriptLang; segment: Segment };
  removed: { id: string };
  /** `moved` comes with a deleted folder: what was in `from` is now in `to`. */
  folders: { folders: Folder[]; moved: { from: string; to: string | null } | null };
  model: { name: ModelName; state: ModelState; progress: number | null };
}
