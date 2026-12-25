// Mirrors CONTRACT.md. Change the contract first, then this file.
export type JobStatus =
  | "queued"
  | "downloading"
  | "transcribing"
  | "done"
  | "error"
  | "cancelled";
export type SourceKind = "instagram" | "youtube" | "file";
export type TranslationStatus = "none" | "queued" | "running" | "done" | "error";
export type TranscriptLang = "original" | "english";
/** Everything a transcript holds: the two languages, and what the video shows. */
export type TextLang = TranscriptLang | "screen";
export type ModelState = "missing" | "downloading" | "ready";
export type ModelName = "transcribe" | "translate";

export type ErrorCode =
  | "invalid_url"
  | "unsupported_url"
  | "too_long"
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
  pinnedAt: string | null;
  usedAt: string | null;
  note: string | null;
  /** Reading the text shown in the video. */
  screen: TranslationStatus;
  screenProgress: number | null;
  screenError: ApiError | null;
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
  /** What the video shows. Null until it has been read, empty when it shows no text. */
  screen: Segment[] | null;
}

export interface NewHighlight {
  lang: TextLang;
  /** The first segment's id, and the character in its text. */
  segment: number;
  start: number;
  /** The last segment's id, and the character after the last one. */
  endSegment: number;
  end: number;
  text: string;
  note: string | null;
}

export interface Highlight extends NewHighlight {
  id: string;
  jobId: string;
  createdAt: string;
}

export interface FoundHighlight extends Highlight {
  title: string | null;
  author: string | null;
}

/** Transcripts by id, in that order, or by folder: null means in none. */
export type Selection = ({ ids: string[] } | { folderId: string | null; inside?: boolean }) & { used?: boolean };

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
  /** In no folder. */
  unsorted: number;
  /** Directly in each folder, by its id. Empty ones are left out. */
  folders: Record<string, number>;
}

/** Whether Claude Code may read the library (CONTRACT.md). Managed from the PC only. */
export interface ClaudeAccess {
  enabled: boolean;
  /** Claude Code has been told the address. */
  connected: boolean;
  /** What to run by hand when it could not be told. */
  command: string | null;
  error: ApiError | null;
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
  /** Offer to transcribe a link copied anywhere. */
  offerLinks: boolean;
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
    live: { jobId: string; lang: TextLang; segments: Segment[] } | null;
  };
  job: Job;
  segment: { jobId: string; lang: TextLang; segment: Segment };
  removed: { id: string };
  highlights: { jobId: string };
  /** `moved` comes with a deleted folder: what was in `from` is now in `to`. */
  folders: { folders: Folder[]; moved: { from: string; to: string | null } | null };
  model: { name: ModelName; state: ModelState; progress: number | null };
}
