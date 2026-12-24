# API contract

The browser only talks to Next.js at `http://127.0.0.1:3000`. The route handler `web/src/app/api/[...path]/route.ts` streams `/api/*` to the worker at `http://127.0.0.1:8210/api/*`. JSON is camelCase. Times are ISO 8601 UTC strings; media positions are seconds (float).

## Types

```ts
type JobStatus = "queued" | "downloading" | "transcribing" | "done" | "error" | "cancelled";
type SourceKind = "instagram" | "file";

interface Job {
  id: string;                 // uuid4 hex
  kind: SourceKind;
  url: string | null;         // normalised Instagram URL, null for files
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
interface Transcript { jobId: string; language: string | null; original: Segment[]; english: Segment[] | null }
interface ApiError { code: ErrorCode; message: string; hint: string }
```

An empty `original` array on a `done` job means no speech was found. That is a result, not an error.

**Slides.** The pictures of a post become one job with `slides` set. Its text is read from the pictures on this computer. `original` then holds exactly one segment per slide, in order: `id` is the slide number minus one, `start` and `end` are 0, `words` is `[]`, and `text` is what the slide says, paragraphs separated by a blank line, or `""` for a slide without text. `transcribing` means the slides are being read. `duration`, `language` and `device` are null, `hasAudio` is false, and there is no translation: `translate` returns the job unchanged.

## Endpoints

| Method and path | Body | Success |
|---|---|---|
| `GET /api/health` | | `{ ok, version, ytDlpVersion, model: { transcribe: ModelState, translate: ModelState } }` |
| `GET /api/jobs?q=&limit=50&offset=0` | | `{ jobs: Job[], total }`, newest first; `q` searches transcript, caption, author, title |
| `POST /api/jobs` | `{ urls: string[] }` (1 to 50) | 201 `{ created: Job[], rejected: { url, error: ApiError }[] }` |
| `POST /api/jobs/upload` | multipart, field `files` (repeatable) | 201, same shape; `rejected[].url` is the file name |
| `GET /api/jobs/{id}` | | `Job` |
| `GET /api/jobs/{id}/transcript` | | `Transcript`; 409 `not_ready` before `done` |
| `POST /api/jobs/{id}/cancel` | | `Job` |
| `POST /api/jobs/{id}/retry` | | `Job` |
| `POST /api/jobs/{id}/translate` | | `Job`; 409 `not_ready` unless `done` |
| `DELETE /api/jobs/{id}` | | 204; hides the job, files are purged after 30 s |
| `POST /api/jobs/{id}/restore` | | `Job`; undoes a delete inside that window, else 404 |
| `GET /api/jobs/{id}/audio` | | audio file, supports Range (206) |
| `GET /api/jobs/{id}/thumbnail` | | image, or 404 |
| `GET /api/jobs/{id}/slides/{n}` | | slide `n` (from 1) as a JPEG, or 404 |
| `GET /api/jobs/{id}/export?format=txt\|srt\|zip&lang=original\|english&timestamps=0\|1` | | attachment; `timestamps` applies to txt. Slides: `txt` and `zip` (`slide-01.jpg`, ..., and `text.txt`), `srt` is a 400. `zip` is a 400 for anything else |
| `GET /api/stats` | | `Stats`, see below |
| `GET /api/events` | | SSE stream |

`ModelState = "missing" | "downloading" | "ready"`.

`Stats`: `{ transcripts, seconds, lastWeek, running }`, all numbers. `transcripts` counts `done` jobs that are not deleted, `seconds` adds up their `duration` (null counts as 0), `lastWeek` counts those of them created in the last 7 days, and `running` counts jobs that are `queued`, `downloading` or `transcribing`, or whose translation is `queued` or `running`.

Errors return `{ error: ApiError }` with a 4xx or 5xx status.

A repeated URL creates a new job. A post starts as one job. Its pictures become one slides job and each video with sound a job of its own. When that makes several, the slides come first, the first keeps the id and siblings are added, which arrive as `job` events. In a post that also has pictures, a video without sound counts as a picture: its cover.

## Server-sent events

Each message is `event: <name>` plus a JSON `data:` line.

| Event | Data |
|---|---|
| `snapshot` | `{ jobs: Job[], model, live: { jobId, lang, segments: Segment[] } \| null }`, sent first on every connection: active jobs plus the 50 newest, and the lines heard so far in the running job |
| `job` | `Job`, on every change; progress limited to about 5 per second per job |
| `segment` | `{ jobId, lang: "original" \| "english", segment: Segment }`, live as each line is recognised. Ids rise by one; a lower id than the last means the run started over, so drop that line and all after it |
| `removed` | `{ id }` |
| `model` | `{ name: "transcribe" \| "translate", state: ModelState, progress: number \| null }` |

A comment ping goes out every 15 s. Clients reconnect and rebuild from `snapshot`.

## Error codes

| Code | When |
|---|---|
| `invalid_url` | not a link, or not an https Instagram link |
| `unsupported_url` | Instagram, but a story, profile or other page without a post |
| `image_only` | the post has neither a video nor a picture that could be used |
| `no_audio` | the video has no audio track |
| `private_or_removed` | private, deleted or not visible logged out |
| `rate_limited` | Instagram is throttling or asking for a login |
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

## Worker modules

`media` functions do no database work; `queue` calls them.

```python
# app/errors.py   (shared, written with this contract)
class AppError(Exception): code, message, hint, status

# app/download.py
@dataclass class MediaItem: source_id, index, count, title, author, caption, duration, audio_path, thumbnail_path, slides
                                                                    # slides: list[Path], [] for sound; audio_path is None for slides
def normalise_url(raw: str) -> str                                  # raises AppError; no network
def fetch(url: str, dest: Path, on_progress: Callable[[float | None], None], cancelled: Callable[[], bool]) -> list[MediaItem]
def probe_upload(path: Path, original_name: str) -> MediaItem       # raises AppError

# app/transcribe.py  runs the model in a child process
def run(audio: Path, task: Literal["transcribe", "translate"], language: str | None,
        on_segment: Callable[[Segment], None], on_progress: Callable[[float], None],
        on_info: Callable[[str, str], None],                        # language, device
        cancelled: Callable[[], bool]) -> list[Segment]

# app/slides.py  reads text from pictures on the processor, offline; the model is part of the package
def run(pictures: list[Path], on_segment: Callable[[Segment], None], on_progress: Callable[[float], None],
        cancelled: Callable[[], bool]) -> list[Segment]             # one per picture
def release() -> None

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

`data/insa.db` (SQLite, WAL): `jobs` (columns mirror `Job`, plus `attempts`, `deleted_at`), `segments` (`job_id, lang, idx, start, end, text, words` as JSON), and `search`, an FTS5 table over title, author, caption and text. A database from an older version gets missing columns added when it is opened. Media lives in `data/media/<job id>/`, slides as `slide-1.jpg` and so on, models in `models/<name>/`.

On startup, unfinished jobs go back to `queued` with their partial files removed. After 3 attempts a job becomes `error`.

## Updates
Only the installed app updates itself, never a development copy. The runner (`scripts/run.mjs` with `scripts/update.mjs`) does the work, because it is what starts and stops everything else. The web server reaches it over a named pipe whose name and key only those two know, the way it reaches the phone gateway.

- **Check:** shortly after start and then once a day, the runner reads the newest published release of `KaguSoftware/insta-tcp` from GitHub. Drafts and pre-releases do not count. It can be switched off; the choice is kept in `data/update.json`. Being offline is not an error in an automatic check.
- **Download:** a newer version is fetched to `updates/` over https, from that repository's releases only, and compared with the SHA-256 published beside it. Anything that does not match is deleted.
- **Install:** only when the user asks, and never while `running` in `Stats` is above 0. The app stops, the installer runs without questions, and the app opens again without opening another browser tab. The old copy stays until the new one has been checked. If it fails, the old version opens again and `error` says so.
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
- **Checks:** the Host must be the exact address and port (this stops DNS rebinding); writes need a matching Origin and `X-Insa: 1`. The gateway then rewrites Host and Origin for 127.0.0.1:3000 and strips the cookie. Streaming, uploads and Range requests pass through unbuffered.
- **A phone cannot manage access:** `/api/remote*` is refused through the gateway.

| Local only, through 127.0.0.1:3000 | Body | Answer |
|---|---|---|
| `GET /api/remote` | | `Remote` |
| `PUT /api/remote` | `{ enabled: boolean, address?: string }` | `Remote` |
| `POST /api/remote/code` | | `{ url, expiresAt }`; replaces any unused code |
| `DELETE /api/remote/devices/{id}` | | `Remote`; the device is cut off at once |

`Remote`: `{ enabled, address: string or null, addresses: { address, label }[], port, devices: { id, name, pairedAt, lastSeenAt }[], warning: ApiError or null, checking: boolean, error: ApiError or null }`

Traffic on the home network is plain HTTP, so the app says to use it on a network you trust. Tailscale addresses are encrypted by Tailscale. Browsers do not allow clipboard reading on plain HTTP, so Paste link is hidden there and Copy uses a fallback.
