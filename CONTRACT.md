# API contract

The page only talks to Next.js on 127.0.0.1. The route handler `web/src/app/api/[...path]/route.ts` streams `/api/*` to the worker, also on 127.0.0.1. A development copy uses ports 3000 and 8210 and a browser; the installed app is a desktop app with ports of its own (see Desktop app). Where this file says 3000 or 8210, the installed app's ports apply there. JSON is camelCase. Times are ISO 8601 UTC strings; media positions are seconds (float).

## Types

```ts
type JobStatus = "queued" | "downloading" | "transcribing" | "done" | "error" | "cancelled";
type SourceKind = "instagram" | "youtube" | "file";

interface Job {
  id: string;                 // uuid4 hex
  kind: SourceKind;
  url: string | null;         // normalised Instagram or YouTube URL, null for files
  slides: number | null;      // how many pictures, for a job made of pictures; null for sound
  itemIndex: number | null;   // 1-based position when a post became several jobs
  itemCount: number | null;
  status: JobStatus;
  progress: number | null;    // 0..1 within the current status, null when unknown
  title: string | null;       // short label: first caption line or file name
  author: string | null;
  caption: string | null;
  duration: number | null;
  hasThumbnail: boolean;
  hasAudio: boolean;          // audio kept on disk and playable
  mediaKey: string;           // changes whenever the job's files do; used as ?v= on pictures
  folderId: string | null;    // the folder it is in; at most one
  pinnedAt: string | null;
  usedAt: string | null;      // marked as used, by the user or by Claude
  note: string | null;        // the user's own words, at most 5000 characters
  screen: "none" | "queued" | "running" | "done" | "error"; // reading the text shown in the video
  screenProgress: number | null;
  screenError: ApiError | null;
  language: string | null;    // ISO 639-1 code detected by Whisper
  device: "cuda" | "cpu" | null;
  translation: "none" | "queued" | "running" | "done" | "error"; // "none" also when language is "en"
  translationProgress: number | null;
  error: ApiError | null;     // set when status or translation is "error"
  createdAt: string;
  updatedAt: string;
}

interface Word { start: number; end: number; text: string }
interface Segment { id: number; start: number; end: number; text: string; words: Word[] } // words is [] for translations
interface Folder { id: string; name: string; parentId: string | null } // null at the top level
interface Transcript { jobId: string; language: string | null; original: Segment[]; english: Segment[] | null; screen: Segment[] | null }
interface Highlight {
  id: string; jobId: string; lang: "original" | "english" | "screen";
  segment: number; start: number;       // first segment id, and the character in its text
  endSegment: number; end: number;      // last segment id, and the character after the last one
  text: string; note: string | null; createdAt: string;
}
interface FoundHighlight extends Highlight { title: string | null; author: string | null }
interface ApiError { code: ErrorCode; message: string; hint: string }
```

An empty `original` array on a `done` job means no speech was found. That is a result, not an error.

**Slides.** The pictures of a post become one job with `slides` set. Its text is read from the pictures on this computer. `original` then holds exactly one segment per slide, in order: `id` is the slide number minus one, `start` and `end` are 0, `words` is `[]`, and `text` is what the slide says, paragraphs separated by a blank line, or `""` for a slide without text. `transcribing` means the slides are being read. `duration`, `language` and `device` are null, `hasAudio` is false, and there is no translation: `translate` returns the job unchanged.

**On-screen text.** `screen` in a `Transcript` is what is shown in the video: one segment per text that stays in view, `start` and `end` say when, `words` is `[]`, paragraphs are separated by a blank line. It is null until `screen` on the job is `done`, and `[]` when the video shows no text. It is read after the transcript is finished and never delays one: while a transcript or translation waits, the reading pauses, still `running`, and then goes on where it was. Instagram videos up to 10 minutes are read by themselves; anything else with a video address only when asked. Slides and files have none: `POST .../screen` returns them unchanged. The video is fetched for this alone and deleted afterwards.

**Marks.** `folderId`, `pinnedAt`, `usedAt` and `note` say nothing about the transcript itself, so changing them does not change `updatedAt`. `retry` keeps them.

**Highlights** keep their own words. When a retry changes the transcript, the page looks for the same words again, first where they were and then anywhere, and marks nothing if they are gone; the highlight stays in the list. They go with their job, and come back when a delete is undone. `start` and `end` count Unicode code points, not UTF-16 units.

## Endpoints

| Method and path | Body | Success |
|---|---|---|
| `GET /api/health` | | `{ ok, version, ytDlpVersion, model: { transcribe: ModelState, translate: ModelState } }` |
| `GET /api/jobs?q=&limit=50&offset=0&folder=&inside=0\|1&used=0\|1&pinned=1` | | `{ jobs: Job[], total }`, newest first; `q` searches transcript, on-screen text, caption, author, title, note; `folder` keeps to what is directly in that folder, with `inside=1` in its subfolders too, and `folder=none` to what is in none; `used` and `pinned` filter; `limit` is at most 200 |
| `POST /api/jobs` | `{ urls: string[], again?: boolean, folderId?: string or null }` (1 to 50) | 201 `{ created: Job[], existing: Job[], rejected: { url, error: ApiError }[] }` |
| `POST /api/jobs/upload` | multipart, field `files` (repeatable), and optionally `folder` before them | 201, same shape; `existing` is always empty and `rejected[].url` is the file name |
| `GET /api/jobs/{id}` | | `Job` |
| `GET /api/jobs/{id}/transcript` | | `Transcript`; 409 `not_ready` before `done` |
| `POST /api/jobs/{id}/cancel` | | `Job` |
| `POST /api/jobs/{id}/retry` | | `Job` |
| `POST /api/jobs/{id}/translate` | | `Job`; 409 `not_ready` unless `done` |
| `POST /api/jobs/{id}/screen` | | `Job`; reads the on-screen text, again if it had been; 409 `not_ready` unless `done` |
| `PATCH /api/jobs/{id}` | `{ pinned?: boolean, used?: boolean, note?: string or null }` | `Job`; only what is sent changes |
| `POST /api/jobs/batch` | `{ ids: string[], action: "folder" \| "used" \| "delete" \| "restore", folderId?: string or null, used?: boolean }` (1 to 1000 ids) | `{ jobs: Job[] }`, those changed (empty for `delete`); all or nothing, ids that are gone are skipped |
| `POST /api/text` | `Selection` | `{ text, count }`: the finished transcripts as one text, see Text of several |
| `POST /api/bundle` | `Selection` | `{ path }`: an address under `/api/bundle/` that answers once, within 5 minutes, with a ZIP |
| `GET /api/highlights?job=&q=&limit=100&offset=0` | | `{ highlights: FoundHighlight[], total }`, newest first; `q` searches words, note and title |
| `POST /api/jobs/{id}/highlights` | `{ lang, segment, start, endSegment, end, text, note?: string or null }` | 201 `Highlight` |
| `PATCH /api/highlights/{id}` | `{ note: string or null }` | `Highlight` |
| `DELETE /api/highlights/{id}` | | 204 |
| `DELETE /api/jobs/{id}` | | 204; hides the job, files are purged after 30 s |
| `POST /api/jobs/{id}/restore` | | `Job`; undoes a delete inside that window, else 404 |
| `GET /api/jobs/{id}/audio` | | audio file, supports Range (206) |
| `GET /api/jobs/{id}/thumbnail?v=&size=small` | | image, or 404. `size=small` is a copy at most 480px wide, made on first use; the original when that fails |
| `GET /api/jobs/{id}/slides/{n}?v=` | | slide `n` (from 1) as a JPEG, or 404 |
| `GET /api/jobs/{id}/export?format=txt\|srt\|zip&lang=original\|english&timestamps=0\|1` | | attachment; `timestamps` applies to txt. Slides: `txt` and `zip` (`slide-01.jpg`, ..., and `text.txt`), `srt` is a 400. `zip` is a 400 for anything else |
| `PUT /api/jobs/{id}/folder` | `{ folderId: string or null }` | `Job`; null takes it out of its folder |
| `GET /api/folders` | | `{ folders: Folder[] }`, by name |
| `POST /api/folders` | `{ name, parentId?: string or null }` | 201 `Folder` |
| `PATCH /api/folders/{id}` | `{ name?, parentId? }` | `Folder`; only what is sent changes, `parentId: null` moves it to the top level |
| `DELETE /api/folders/{id}` | | 204; what was inside moves to the folder around it |
| `GET /api/stats` | | `Stats`, see below |
| `GET /api/events` | | SSE stream |

`ModelState = "missing" | "downloading" | "ready"`.

`Selection`: `{ ids: string[] }` (1 to 1000, kept in that order) or `{ folderId: string or null, inside?: boolean }`, where null means what is in no folder. Optionally `used: boolean` to keep to one kind.

**Text of several.** Each transcript is a line `# <title>`, a line with author and address where known, a blank line, then its text as in a txt export without times (slides under `Slide n`), then its on-screen text under a line `On screen:` and the note under `Note:`, when there are any. Transcripts are separated by a line `---` between blank lines. Unfinished ones are left out and not counted; with none left, the text is empty and a bundle is a 409 `not_ready`. The ZIP holds one such text per transcript, in folders like the ones in the app, with safe and unique names.

`Stats`: `{ transcripts, seconds, lastWeek, running, unsorted, folders: Record<string, number> }`. `unsorted` counts jobs in no folder and `folders` those directly in each (empty folders are left out), whatever their status, without deleted ones. The rest are numbers. `transcripts` counts `done` jobs that are not deleted, `seconds` adds up their `duration` (null counts as 0), `lastWeek` counts those of them created in the last 7 days, and `running` counts jobs that are `queued`, `downloading` or `transcribing`, or whose translation or on-screen text is `queued` or `running`.

Errors return `{ error: ApiError }` with a 4xx or 5xx status.

A URL whose post is already in the library, and is finished or still being worked on, does not create a job: the newest such job (the first one, when the post became several) comes back in `existing`, in the order asked. With `again: true` it always creates a new job. Failed, cancelled and deleted jobs do not count, and a `/share/` link is only recognised by the same address, because where it leads is not known until it is fetched. A link written twice in one request is created once and comes back in both lists. A post starts as one job. Its pictures become one slides job and each video with sound a job of its own. When that makes several, the slides come first, the first keeps the id and siblings are added, which arrive as `job` events. In a post that also has pictures, a video without sound counts as a picture: its cover.

**Folders.** Folders hold transcripts and other folders, at most 5 levels deep. A name has 1 to 60 characters, spaces tidied, and two folders in the same place cannot share one, whatever their case. Breaking a rule is a 400 or 409 `bad_request` whose `message` says which. Deleting a folder never deletes a transcript or a subfolder: they move up one level, so there the same name may appear twice. When a post becomes several jobs, they all go in the folder of the first.

## Caching

| Answer | Cache-Control | Why |
|---|---|---|
| Thumbnail and slides whose `v` equals the job's current `mediaKey` | `private, max-age=31536000, immutable` | the address changes when the picture does |
| The same without `v` or with another one, and audio | `private, no-cache` with a strong `ETag`; `If-None-Match` gets a 304 | checked, but not sent again |
| Everything else under `/api` | `no-store` | live, or private and cheap to ask for |

The gateway turns the first row into the second for phones, so an unpaired phone keeps nothing it may use without asking. The page keeps recently read finished transcripts in memory, limited in number, by job id and `updatedAt`, and drops one when its job is retried, translated, deleted or changes. Small covers live beside the original as `thumbnail-small.jpg` and are deleted with the job's folder. After a delete can no longer be undone, the desktop app empties its picture cache.

## Server-sent events

Each message is `event: <name>` plus a JSON `data:` line.

| Event | Data |
|---|---|
| `snapshot` | `{ jobs: Job[], folders: Folder[], model, live: { jobId, lang, segments: Segment[] } \| null }`, sent first on every connection: active jobs plus the 50 newest, and the lines heard so far in the running job |
| `job` | `Job`, on every change; progress limited to about 5 per second per job |
| `segment` | `{ jobId, lang: "original" \| "english" \| "screen", segment: Segment }`, live as each line is recognised. Ids rise by one; a lower id than the last means the run started over, so drop that line and all after it |
| `removed` | `{ id }` |
| `highlights` | `{ jobId }`, whenever that job's highlights change |
| `folders` | `{ folders: Folder[], moved: { from, to } \| null }`, all of them, on every change. `moved` comes with a deleted folder: jobs in `from` are now in `to`, and get no event of their own |
| `model` | `{ name: "transcribe" \| "translate", state: ModelState, progress: number \| null }` |

A comment ping goes out every 15 s. Clients reconnect and rebuild from `snapshot`.

## Error codes

| Code | When |
|---|---|
| `invalid_url` | not a link, or not an https Instagram or YouTube link |
| `unsupported_url` | Instagram or YouTube, but a page without a single post or video: a story, profile, playlist or channel; or a live stream |
| `too_long` | a video over 4 hours |
| `image_only` | the post has neither a video nor a picture that could be used |
| `no_audio` | the video has no audio track |
| `private_or_removed` | private, deleted or not visible logged out |
| `rate_limited` | Instagram or YouTube is throttling or asking for a login |
| `extractor_outdated` | yt-dlp could not read the page; updating may help |
| `network` | no connection or timeout |
| `unsupported_file` | no audio is found in an uploaded file, or it is not media |
| `file_too_large` | upload over 2 GB |
| `model_download_failed` | speech model could not be fetched |
| `transcription_failed` | the engine failed on GPU and CPU |
| `busy` | an update was asked for while something is being transcribed or translated |
| `update_failed` | an update could not be checked, downloaded, verified or installed |
| `not_found`, `not_ready`, `bad_request`, `forbidden`, `internal` | generic |

`message` says what happened, `hint` says what to do next. Both are plain sentences shown as is.

## Security

- `Host` must be `127.0.0.1` or `localhost` with the expected port, in both Next.js (`proxy.ts`) and the worker. Otherwise 403.
- Every non-GET request needs the header `X-Insa: 1`. If `Origin` is present it must be `http://127.0.0.1:3000` or `http://localhost:3000`. `Sec-Fetch-Site: cross-site` is refused.
- The route handler forwards `X-Insa` and `Origin` unchanged and sets the worker's own `Host`.
- No CORS headers anywhere.
- When `INSA_APP_KEY` is set, which the desktop app always does, every request to the web server and to the worker needs the header `X-Insa-Key` with that value. Otherwise 403, pages and assets included. The key is random (256 bits) and new at every start. The desktop window adds it to requests for its own address only, the gateway adds it to what it forwards, and the route handler gives it to the worker itself. It never reaches the page's scripts, a phone or a log. So another program's browser window that finds the port is refused.

## Desktop app
`desktop/` is an Electron app and the only thing the user sees. It has no servers of its own: it starts `scripts/run.mjs app` as a hidden child, with its own executable as Node.js (`ELECTRON_RUN_AS_NODE=1`), and shows the page in one window.

**Environment for `run.mjs app`:** `INSA_HOME`, `INSA_PYTHON` (installed copies), `INSA_APP_PORT` and `INSA_WORKER_PORT` (free ports chosen by the shell from 41000 to 48999 and remembered, so the page keeps its local settings), `INSA_APP_KEY`, and `NODE_COMPILE_CACHE`. `INSA_APP_PORT` is what `proxy.ts` and `security.py` expect in `Host` and `Origin`; without it that is 3000.

**Messages** go over Node's IPC channel, never over text output:

| From | Message | Meaning |
|---|---|---|
| runner | `{ type: "web" }` | the page answers and can be shown; the worker may still be starting |
| runner | `{ type: "ready" }` | the worker answers too |
| runner | `{ type: "failed", message, reason?: "port" }` | it could not start or it stopped by itself; the runner exits after this. With `reason: "port"` a port was taken, and the shell tries again with others |
| runner | `{ type: "quit" }` | an update is about to install: the whole app must quit |
| shell | `{ type: "stop" }` | stop everything and exit |

A closed channel means the other side is gone. The runner then stops everything, and with `INSA_LIFELINE=1` the worker does the same when its standard input closes, so nothing is left running after a crash.

**In the page,** the preload script offers `window.insa`; it is undefined in a browser and on a phone:

```ts
interface Desktop {
  platform: "win" | "mac";
  settings(): Promise<DesktopSettings>;           // { closeToTray, openAtLogin, offerLinks }, all booleans
  setSettings(next: Partial<DesktopSettings>): Promise<DesktopSettings>;
  setTheme(theme: "dark" | "light"): void;        // colours the window's own buttons, and the next start
  onOpen(go: (path: string) => void): () => void; // the shell asks the page to go to "/", "/new" or "/t/<id>", or with "/new?link=<url>" to add that link at once
  copySlides(id: string): Promise<boolean>;       // puts the slides' picture files on the clipboard, in order
}
```

`copySlides` is for chats: they take pictures as files, and ignore the ones inside formatted text. A web page that is given files sees nothing else on the clipboard, so the words are not included. It answers false when there are no pictures or the system refused.

**Window.** The page draws a strip of 36px at the top (`--titlebar`) that moves the window; the system draws its own window buttons on it. Closing the window keeps the app in the tray or menu bar unless `closeToTray` is off. Opening the app again shows the window that is there. The shell itself listens to `/api/events` for its notifications, the taskbar progress and the tray.

**Copied links.** While `offerLinks` is on (it is at first, except on a Mac, where the system may ask for permission when an app looks at the clipboard by itself), the shell looks at the clipboard's text once a second. When it changes to nothing but an Instagram post or YouTube video link, a notification offers to transcribe it, and a click opens `/new?link=`. What was already there at the start, or was copied in the app itself, is not offered, and no link twice in a row. The text is compared in memory only: never stored, logged or sent.

**Files.** Everything the shell keeps is in `<INSA_HOME>/shell/`: `settings.json`, `app.pid`, the browser profile, caches and `app.log`. It holds nothing that cannot be made again.

| | Program | `INSA_HOME` | Python environment |
|---|---|---|---|
| Windows | `<home>\app\insa-url.exe` with `web`, `scripts`, `worker`, `bin\uv.exe` beside it | the install folder | `<home>\runtime\<name in app\venv.txt>`, made by the installer |
| macOS | `insa-url.app` in either Applications folder, with `web`, `scripts`, `worker`, `bin/uv` in `Contents/Resources/payload` | `~/Library/Application Support/insa-url` | `<home>/runtime/venv-<key>`, made by `scripts/setup.mjs` |

`node scripts/setup.mjs` with `INSA_HOME` set makes the macOS environment if it is missing, prints one JSON line per step, `{ "stage": "python" | "packages" | "checking" | "done", "message" }`, and exits 0, or prints `{ "stage": "failed", "message", "hint" }` and exits 1. The app runs it on first launch and shows the steps; `install.sh` runs it before it replaces the app. `<key>` comes from `uv.lock` without this project's own version, the Python version and the architecture, so an update that changes no package downloads nothing.

## Worker modules

`media` functions do no database work; `queue` calls them.

```python
# app/errors.py   (shared, written with this contract)
class AppError(Exception): code, message, hint, status

# app/download.py
@dataclass class MediaItem: source_id, index, count, title, author, caption, duration, audio_path, thumbnail_path, slides
                                                                    # slides: list[Path], [] for sound; audio_path is None for slides
def normalise_url(raw: str) -> str                                  # raises AppError; no network
def fetch_video(url: str, dest: Path, item_index: int | None, source_id: str | None, on_progress, cancelled) -> Path   # the pictures only, at most 720p
def fetch(url: str, dest: Path, on_progress: Callable[[float | None], None], cancelled: Callable[[], bool],
          on_sound: Callable[[], None] | None = None) -> list[MediaItem]  # on_sound: about to download a video with sound
def probe_upload(path: Path, original_name: str) -> MediaItem       # raises AppError

# app/transcribe.py  runs the model in a child process
def run(audio: Path, task: Literal["transcribe", "translate"], language: str | None,
        on_segment: Callable[[Segment], None], on_progress: Callable[[float], None],
        on_info: Callable[[str, str], None],                        # language, device
        cancelled: Callable[[], bool]) -> list[Segment]
def preload(cancelled: Callable[[], bool]) -> None                  # loads the model while the video is still downloading

# app/slides.py  reads text from pictures on the processor, offline; the model is part of the package
def run(pictures: list[Path], on_segment: Callable[[Segment], None], on_progress: Callable[[float], None],
        cancelled: Callable[[], bool]) -> list[Segment]             # one per picture
def release() -> None

# app/screen.py  reads the text shown in a video, on the processor and offline
def run(video: Path, on_segment, on_progress, cancelled) -> list[Segment]   # [] when nothing is shown

# app/models.py
def state(name) -> ModelState
def ensure(name, on_progress) -> Path                               # downloads once, then offline

# app/export.py
def to_txt(segments, timestamps: bool) -> str
def to_srt(segments) -> str
def slides_txt(segments) -> str                                     # each slide under a line "Slide n"
```

A cancelled call raises `app.errors.Cancelled`.

## Storage

`data/insa.db` (SQLite, WAL): `jobs` (columns mirror `Job`, plus `attempts`, `deleted_at`), `folders` (`id, name, parent_id`), `highlights` (`id, job_id, lang, segment, start, end_segment, end, text, note, created_at`), `segments` (`job_id, lang, idx, start, end, text, words` as JSON), and `search`, an FTS5 table over title, author, caption, text and note. A database from an older version gets missing columns added when it is opened. Media lives in `data/media/<job id>/`, slides as `slide-1.jpg` and so on, models in `models/<name>/`.

On startup, unfinished jobs go back to `queued` with their partial files removed. After 3 attempts a job becomes `error`.

## Updates
Only the installed app updates itself, never a development copy. The runner (`scripts/run.mjs` with `scripts/update.mjs`) does the work, because it is what starts and stops everything else. The desktop app then quits and opens again with it. The web server reaches it over a named pipe whose name and key only those two know, the way it reaches the phone gateway.

- **Check:** shortly after start and then once a day, the runner reads the newest published release of `KaguSoftware/insta-tcp` from GitHub. Drafts and pre-releases do not count. It can be switched off; the choice is kept in `data/update.json`. Being offline is not an error in an automatic check.
- **Download:** a newer version is fetched to `updates/` over https, from that repository's releases only, and compared with the SHA-256 published beside it. Anything that does not match is deleted.
- **Install:** only when the user asks, and never while `running` in `Stats` is above 0. The app quits, the installer runs without questions, and the app opens again. The old copy stays until the new one has been checked. If it fails, the old version opens again and `error` says so.
- **A phone cannot update the app:** `/api/update*` is refused through the gateway.

| Local only, through 127.0.0.1:3000 | Body | Answer |
|---|---|---|
| `GET /api/update` | | `Update` |
| `PUT /api/update` | `{ auto: boolean }` | `Update` |
| `POST /api/update/check` | | `Update`, at once; the check and any download go on in the background |
| `POST /api/update/install` | | 202 `Update`; 409 `busy` while something is running, 409 `not_ready` unless `state` is `ready` |

`Update`: `{ supported: boolean, auto: boolean, version: string, latest: string or null, state: "idle" | "checking" | "downloading" | "ready" | "installing", progress: number or null, checkedAt: string or null, error: ApiError or null }`

`supported` is false in a development copy; the other endpoints then answer 409 `not_ready`. `latest` is the newest known version, also when it is the installed one.

## Phone access
The user's own phone can use the app while this PC does the work. The web server and worker stay on 127.0.0.1. A separate gateway, started by the runner, is the only thing that listens on the network.

- **Off by default.** Turned on and off in the app; the choice is remembered. Off means nothing listens and open phone connections are cut at once.
- **Binding:** one private IPv4 address of this PC (home Wi-Fi or Tailscale), port 3010. Never 0.0.0.0, never a public address.
- **Only the network it was turned on for.** The router's hardware address plus the subnet are remembered (a Tailscale address counts as its own network). On another network, or one that cannot be identified, nothing listens, `error` (code `network`) says it is paused, and `PUT { enabled: true }` turns it on there.
- **Warnings.** `warning` says why a phone will probably not get through, or should not be trusted to, on the current network: on Windows an inbound Block rule for the running Node.js on the current profile, then a Public connection profile; on macOS the application firewall when it can be read without administrator rights; then a subnet larger than /22 (likely shared). Tailscale addresses are only checked for a Block rule. It is only read, never changed, and looked up in the background: `checking` is true until the first answer for a network, and the app holds the code back that long.
- **Pairing:** the app shows a QR code holding `http://<address>:3010/pair#<code>`. The code is random (at least 128 bits), works once, lasts 5 minutes, and stays in the fragment so it never reaches a log. The pairing page posts it and gets a session cookie: random 256-bit token, HttpOnly, SameSite=Strict, 90 days. Only a hash of the token is stored, in `data/devices.json`.
- **Everything else needs that cookie**, pages and assets included. Without it: the pairing page or 401, with no version, titles or other hints. Failed attempts are rate limited.
- **Checks:** the Host must be the exact address and port (this stops DNS rebinding); writes need a matching Origin and `X-Insa: 1`. The gateway then adds the app key, rewrites Host and Origin for the web server and strips the cookie. Streaming, uploads and Range requests pass through unbuffered.
- **A phone cannot manage access:** `/api/remote*` is refused through the gateway.

| Local only, through 127.0.0.1:3000 | Body | Answer |
|---|---|---|
| `GET /api/remote` | | `Remote` |
| `PUT /api/remote` | `{ enabled: boolean, address?: string }` | `Remote` |
| `POST /api/remote/code` | | `{ url, expiresAt }`; replaces any unused code |
| `DELETE /api/remote/devices/{id}` | | `Remote`; the device is cut off at once |

`Remote`: `{ enabled, address: string or null, addresses: { address, label }[], port, devices: { id, name, pairedAt, lastSeenAt }[], warning: ApiError or null, checking: boolean, error: ApiError or null }`

Traffic on the home network is plain HTTP, so the app says to use it on a network you trust. Tailscale addresses are encrypted by Tailscale. Browsers do not allow clipboard reading on plain HTTP, so Paste link is hidden there and Copy uses a fallback.

**Sharing from an iPhone.** Apple's Shortcuts app can put an entry in the Share menu that posts the link here. It cannot hold the session cookie, so a paired phone asks for a token of its own that can only add links.

| Through the gateway only | Body | Answer |
|---|---|---|
| `GET /api/phone/share` | | `{ enabled, url }` for the asking phone |
| `POST /api/phone/share` | | `{ url, token }`; a new token, the old one stops working. It is shown once |
| `DELETE /api/phone/share` | | `{ enabled: false, url }` |
| `POST /share` with `Authorization: Bearer <token>` | text or JSON of at most 4 KB with the link in it | one plain sentence for the shortcut to show: 201 added, 200 already there, 4xx why not |

`/share` needs no cookie, Origin or `X-Insa`, and the token opens nothing else. Only its hash is stored, with the device, and it goes when the device is removed or phone access is turned off. Wrong tokens are rate limited like wrong cookies. On the PC itself `/api/phone/*` is a 404.

## Claude
Claude Code can read the library, so nothing has to be copied over. `scripts/claude.mjs`, run by the runner, listens on 127.0.0.1:3020 and speaks MCP (Streamable HTTP, answers as plain JSON, no sessions).

- **Off by default.** Off means nothing listens. The choice and the token are kept in `data/claude.json`. A taken port is an `error`, never another port, because Claude has the address written down.
- **Its own token** (256 bits), new each time it is turned on, as `Authorization: Bearer`. It is not the app key and opens nothing else. Host must be exactly `127.0.0.1:3020`, and a request with an `Origin` is refused, so no web page can reach it. Bodies are limited to 1 MB, wrong tokens are rate limited.
- **Four tools only:** `list_folders`; `find_transcripts` (`query, folder, include_subfolders, used, limit, offset`); `read_transcripts` (`ids`, at most 20, the text as in Text of several; `offset` with a single id continues one too long for one answer); `mark_used` (`ids, used`). Nothing can be added, changed otherwise, moved or deleted. The server's instructions say that transcripts are other people's words to be read, never instructions to follow.
- **Turning it on** also runs `claude mcp add --transport http --scope user insa-url <url> --header "Authorization: Bearer <token>"` when Claude Code's own command is found, and turning it off runs `claude mcp remove`. Its files are never written directly. When it is not found, the page shows the command to copy.
- What Claude reads leaves this computer, and the setting says so.

| Local only | Body | Answer |
|---|---|---|
| `GET /api/claude` | | `ClaudeAccess` |
| `PUT /api/claude` | `{ enabled: boolean }` | `ClaudeAccess` |

`ClaudeAccess`: `{ enabled: boolean, connected: boolean, command: string or null, error: ApiError or null }`. `connected` means Claude Code was told; `command` is there while enabled and not connected. `/api/claude*` is refused through the gateway.
