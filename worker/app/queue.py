"""The single worker thread and every job state change.

Routes and the thread both change jobs, so each change happens under `self.lock` and is
published before the lock is released. That keeps events in the order of the writes.
"""

import logging
import re
import shutil
import sys
import threading
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

from app.db import ACTIVE, Database, now, to_job
from app.errors import AppError, Cancelled
from app.events import Hub
from app.folders import Folders
from app.schemas import Job, Segment

log = logging.getLogger("insa.queue")

MAX_ATTEMPTS = 3
PROGRESS_INTERVAL = 0.2
JOB_ID = re.compile(r"[0-9a-f]{32}")
POST = re.compile(r"(https://www\.instagram\.com/)(?:p|reel|tv)(/[\w-]+/?)")
YOUTUBE = "https://www.youtube.com/"
SCREEN_AUTO = 600  # seconds: the longest video whose text is read without being asked
FETCH_SHARE = 0.2  # of the screen's progress, for getting the video
# What is wrong with a job's translation or screen text is written here.
FAILURE = {"translation": "error", "screen": "screen_error"}


class Engine:
    """The media modules, imported on first use so tests can swap this whole object."""

    def normalise_url(self, raw: str) -> str:
        # Not through app.download, which would make a first link wait for yt-dlp.
        from app.engine import links

        return links.normalise_url(raw)

    def fetch(self, url, dest, on_progress, cancelled, on_sound=None):
        from app import download

        return download.fetch(url, dest, on_progress, cancelled, on_sound)

    def fetch_video(
        self, url, dest, item_index, source_id, on_progress, cancelled
    ) -> Path:
        from app import download

        return download.fetch_video(
            url, dest, item_index, source_id, on_progress, cancelled
        )

    def read_screen(self, video, on_segment, on_progress, cancelled):
        from app import screen

        return screen.run(video, on_segment, on_progress, cancelled)

    def preload(self, cancelled) -> None:
        """Start loading the speech model, without waiting for it."""

        def load() -> None:
            try:
                from app import transcribe

                transcribe.preload(cancelled)
            except Exception:  # only a head start is lost
                log.warning("could not load the speech model early", exc_info=True)

        threading.Thread(target=load, name="insa-preload", daemon=True).start()

    def probe_upload(self, path, original_name):
        from app import download

        return download.probe_upload(path, original_name)

    def read_slides(self, pictures, on_segment, on_progress, cancelled):
        from app import slides

        return slides.run(pictures, on_segment, on_progress, cancelled)

    def transcribe(
        self, audio, task, language, on_segment, on_progress, on_info, cancelled
    ):
        from app import transcribe

        return transcribe.run(
            audio, task, language, on_segment, on_progress, on_info, cancelled
        )

    def model_state(self, name: str) -> str:
        from app import models

        return models.state(name)

    def ensure_model(self, name, on_progress):
        from app import models

        return models.ensure(name, on_progress)

    def to_txt(self, segments, timestamps: bool) -> str:
        from app import export

        return export.to_txt(segments, timestamps)

    def to_srt(self, segments) -> str:
        from app import export

        return export.to_srt(segments)

    def slides_txt(self, segments) -> str:
        from app import export

        return export.slides_txt(segments)

    def release(self) -> None:
        for name in ("app.transcribe", "app.slides"):
            if module := sys.modules.get(name):
                module.release()


def to_segment(raw) -> Segment:
    return Segment.model_validate(raw, from_attributes=True)


def slide_name(number: int) -> str:
    return f"slide-{number}.jpg"


def fetched(row) -> bool:
    """Whether the job's media has been recorded, so it need not be fetched again."""
    return bool(row["audio_file"] or row["slides"])


def same_post(url: str) -> list[str]:
    """Every address the same post has: /p/, /reel/ and /tv/ all lead to it."""
    match = POST.fullmatch(url)
    if not match:
        return [url]
    return [f"{match[1]}{kind}{match[2]}" for kind in ("p", "reel", "tv")]


def missing() -> AppError:
    return AppError("not_found", "That job does not exist.", "Refresh the list.", 404)


@dataclass
class Token:
    job_id: str
    task: str  # "transcribe", "translate" or "screen"
    cancel: threading.Event = field(default_factory=threading.Event)


class Throttle:
    def __init__(self, interval: float = PROGRESS_INTERVAL) -> None:
        self.interval = interval
        self.last = 0.0

    def ready(self) -> bool:
        if time.monotonic() - self.last < self.interval:
            return False
        self.last = time.monotonic()
        return True


class Queue:
    def __init__(
        self,
        db: Database,
        hub: Hub,
        engine: Engine,
        media: Path,
        purge_after: float = 30.0,
    ) -> None:
        self.db = db
        self.hub = hub
        self.engine = engine
        self.media = media
        self.purge_after = purge_after
        self.lock = threading.RLock()
        self.folders = Folders(db, hub, self.lock)
        self.running: Token | None = None
        # A screen reading that waits while something more urgent runs.
        self.paused: Token | None = None
        self.live: dict | None = None  # lines of the running job, for late subscribers
        # Jobs whose screen text is being read again: a cancel leaves them "done". Segments
        # tell the same after a restart, unless the video showed no text.
        self._read_before: set[str] = set()
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._threads: list[threading.Thread] = []

    # Lifecycle

    def start(self, run: bool = True) -> None:
        self.media.mkdir(parents=True, exist_ok=True)
        self.recover()
        if run:
            self._threads = [
                threading.Thread(target=self._work, name="insa-queue", daemon=True),
                threading.Thread(target=self._janitor, name="insa-purge", daemon=True),
            ]
            for thread in self._threads:
                thread.start()

    def stop(self, timeout: float = 3.0) -> None:
        self._stop.set()
        self._wake.set()
        for thread in self._threads:
            thread.join(timeout)
        self.engine.release()

    def recover(self) -> None:
        with self.lock:
            self.purge(0)
            for row in self.db.rows(f"deleted_at IS NULL AND {ACTIVE}"):
                self._recover_job(row)
            known = {row["id"] for row in self.db.rows("1")}
            for folder in self.media.iterdir():
                if folder.name not in known and JOB_ID.fullmatch(folder.name):
                    shutil.rmtree(folder, ignore_errors=True)

    def _recover_job(self, row) -> None:
        error = AppError(
            "internal",
            "This job was interrupted three times.",
            "Retry it. If it stops again, restart the computer.",
        ).as_dict()
        worn = row["attempts"] >= MAX_ATTEMPTS
        if row["status"] == "done":
            self._discard_video(row["id"])
            for column, failure in FAILURE.items():
                if row[column] == "running":
                    fields = {column: "error", failure: error} if worn else {}
                    fields = fields or {column: "queued"}
                    self.db.update(row["id"], **{f"{column}_progress": None}, **fields)
            return
        if not fetched(row):
            shutil.rmtree(self.folder(row["id"]), ignore_errors=True)
        if row["status"] == "queued":
            return
        if worn:
            self.db.update(row["id"], status="error", progress=None, error=error)
        else:
            self.db.update(row["id"], status="queued", progress=None)

    # Files

    def folder(self, job_id: str) -> Path:
        return self.media / job_id

    def file(self, row, column: str) -> Path | None:
        if not row[column]:
            return None
        path = self.folder(row["id"]) / row[column]
        return path if path.is_file() else None

    def slide_files(self, row) -> list[Path] | None:
        """The job's pictures in order, or None unless every one of them is there."""
        if not row["slides"]:
            return None
        paths = [
            self.folder(row["id"]) / slide_name(n) for n in range(1, row["slides"] + 1)
        ]
        return paths if all(path.is_file() for path in paths) else None

    def _discard_video(self, job_id: str) -> None:
        """The video was fetched to read its text, and is not kept."""
        for path in self.folder(job_id).glob("video-*"):
            try:
                path.unlink(missing_ok=True)
            except OSError:
                log.warning("could not delete %s", path, exc_info=True)

    def _on_disk(self, row) -> bool:
        if row["slides"]:
            return self.slide_files(row) is not None
        return self.file(row, "audio_file") is not None

    def _adopt(self, job_id: str, source: Path | None) -> str | None:
        """Make sure a media file is in the job's own folder and return its name."""
        if source is None or not Path(source).is_file():
            return None
        source = Path(source)
        folder = self.folder(job_id)
        folder.mkdir(parents=True, exist_ok=True)
        if source.resolve().parent != folder.resolve():
            shutil.copy2(source, folder / source.name)
        return source.name

    def _media_fields(self, job_id: str, item) -> dict:
        for picture in item.slides:
            self._adopt(job_id, picture)
        self._adopt(job_id, getattr(item, "entry_path", None))
        return {
            "source_id": item.source_id,
            "slides": len(item.slides) or None,
            "title": item.title,
            "author": item.author,
            "caption": item.caption,
            "duration": item.duration,
            "audio_file": self._adopt(job_id, item.audio_path),
            "thumbnail_file": self._adopt(job_id, item.thumbnail_path),
            # Pictures are addressed by this, so a new one is never taken for the old.
            "media_key": uuid.uuid4().hex[:16],
        }

    # Reads and publishing

    def require(self, job_id: str):
        row = self.db.row(job_id)
        if row is None or row["deleted_at"] is not None:
            raise missing()
        return row

    def get(self, job_id: str) -> Job:
        return to_job(self.require(job_id))

    def publish(self, job_id: str) -> Job:
        row = self.db.row(job_id)
        job = to_job(row)
        if row["deleted_at"] is None:
            self.hub.publish("job", job.model_dump(by_alias=True))
        return job

    def model_states(self) -> dict[str, str]:
        states = {}
        for name in ("transcribe", "translate"):
            try:
                states[name] = self.engine.model_state(name)
            except Exception:
                log.exception("could not read the %s model state", name)
                states[name] = "missing"
        return states

    def snapshot(self) -> dict:
        jobs = [job.model_dump(by_alias=True) for job in self.db.snapshot_jobs()]
        folders = [folder.model_dump(by_alias=True) for folder in self.folders.all()]
        return {
            "jobs": jobs,
            "folders": folders,
            "model": self.model_states(),
            "live": self.live,
        }

    # Actions

    def _still_there(self, folder_id: str | None) -> str | None:
        """The folder, unless it was deleted since the request was checked."""
        if folder_id is None:
            return None
        try:
            self.folders.require(folder_id)
        except AppError:
            return None
        return folder_id

    def add_url(
        self, url: str, again: bool = False, folder_id: str | None = None
    ) -> tuple[Job, bool]:
        """A job for the link, and whether the library already had it."""
        with self.lock:
            # Looked up and added under one lock, so two requests cannot both add it.
            if not again and (found := self.db.find_post(same_post(url))):
                return found, True
            job_id = uuid.uuid4().hex
            self.db.insert(
                id=job_id,
                kind="youtube" if url.startswith(YOUTUBE) else "instagram",
                url=url,
                status="queued",
                folder_id=self._still_there(folder_id),
            )
            job = self.publish(job_id)
        self._wake.set()
        return job, False

    def add_upload(
        self, job_id: str, item, name: str, folder_id: str | None = None
    ) -> Job:
        with self.lock:
            fields = self._media_fields(job_id, item)
            fields["title"] = fields["title"] or name
            # A converted upload leaves the original behind, which nothing reads again.
            used = {fields["audio_file"], fields["thumbnail_file"]}
            for path in self.folder(job_id).iterdir():
                if path.name not in used:
                    path.unlink(missing_ok=True)
            fields["folder_id"] = self._still_there(folder_id)
            self.db.insert(id=job_id, kind="file", status="queued", **fields)
            job = self.publish(job_id)
        self._wake.set()
        return job

    def cancel(self, job_id: str) -> Job:
        with self.lock:
            self._cancel(self.require(job_id))
            return self.publish(job_id)

    def tokens(self, job_id: str | None = None) -> list[Token]:
        """What has been started and not finished, of one job or of all."""
        started = [token for token in (self.running, self.paused) if token]
        return [t for t in started if job_id is None or t.job_id == job_id]

    def _cancel(self, row) -> None:
        if row["status"] in ("queued", "downloading", "transcribing"):
            self.db.update(row["id"], status="cancelled", progress=None)
        else:
            if row["translation"] in ("queued", "running"):
                self.db.update(row["id"], translation="none", translation_progress=None)
            if row["screen"] in ("queued", "running"):
                earlier = row["id"] in self._read_before or bool(
                    self.db.segments(row["id"], "screen")
                )
                self.db.update(
                    row["id"],
                    screen="done" if earlier else "none",
                    screen_progress=None,
                )
        for token in self.tokens(row["id"]):
            token.cancel.set()

    def retry(self, job_id: str) -> Job:
        with self.lock:
            row = self.require(job_id)
            if row["status"] in ("error", "cancelled"):
                self.db.clear_segments(job_id)
                self.db.update(
                    job_id, status="queued", progress=None, error=None, attempts=0,
                    language=None, device=None, translation="none",
                    translation_progress=None, screen="none", screen_progress=None,
                    screen_error=None, queued_at=now(),
                )  # fmt: skip
                self._read_before.discard(job_id)
            else:
                if row["translation"] == "error":
                    self._queue_translation(job_id)
                if row["screen"] == "error":
                    self._queue_screen(job_id)
            job = self.publish(job_id)
        self._wake.set()
        return job

    def translate(self, job_id: str) -> Job:
        with self.lock:
            row = self.require(job_id)
            if row["status"] != "done":
                raise AppError(
                    "not_ready",
                    "The transcript is not finished yet.",
                    "Translate it once the job is done.",
                    409,
                )
            nothing_to_do = (
                row["slides"]
                or row["language"] == "en"
                or not self.db.segments(job_id, "original")
            )
            if nothing_to_do or row["translation"] not in ("none", "error"):
                return to_job(row)
            self._queue_translation(job_id)
            job = self.publish(job_id)
        self._wake.set()
        return job

    def _queue_translation(self, job_id: str) -> None:
        self.db.update(job_id, translation="queued", translation_progress=None, error=None,
                       attempts=0, queued_at=now())  # fmt: skip

    def read_screen(self, job_id: str) -> Job:
        """Read the text shown in the video, again if it had been."""
        with self.lock:
            row = self.require(job_id)
            if row["status"] != "done":
                raise AppError(
                    "not_ready",
                    "The transcript is not finished yet.",
                    "Read the text on screen once the job is done.",
                    409,
                )
            nothing_to_do = row["kind"] == "file" or row["slides"]
            if nothing_to_do or row["screen"] in ("queued", "running"):
                return to_job(row)
            self._queue_screen(job_id)
            job = self.publish(job_id)
        self._wake.set()
        return job

    def _queue_screen(self, job_id: str) -> None:
        row = self.db.row(job_id)
        if row["screen"] == "done":
            self._read_before.add(job_id)
        # One count serves both, and a running translation is in the middle of using it.
        attempts = {} if row["translation"] == "running" else {"attempts": 0}
        self.db.update(job_id, screen="queued", screen_progress=None, screen_error=None,
                       queued_at=now(), **attempts)  # fmt: skip

    def put_in_folder(self, job_id: str, folder_id: str | None) -> Job:
        with self.lock:
            self.require(job_id)
            if folder_id is not None:
                self.folders.require(folder_id)
            self.folders.put(job_id, folder_id)
            return self.publish(job_id)

    def delete(self, job_id: str) -> None:
        with self.lock:
            row = self.require(job_id)
            if self.tokens(job_id):
                self._set_aside(row)
            self.db.update(job_id, deleted_at=time.time())
            self.hub.publish("removed", {"id": job_id})

    def _set_aside(self, row) -> None:
        """Stop a running job but leave it in line, so that restore is a true undo."""
        for token in self.tokens(row["id"]):
            token.cancel.set()
        attempts = max(row["attempts"] - 1, 0)
        # A job the user had already cancelled has neither state and stays cancelled.
        if row["status"] in ("downloading", "transcribing"):
            self.db.update(row["id"], status="queued", progress=None, attempts=attempts)
        if row["translation"] == "running":
            self.db.update(
                row["id"],
                translation="queued",
                translation_progress=None,
                attempts=attempts,
            )
        if row["screen"] == "running":
            self.db.update(
                row["id"], screen="queued", screen_progress=None, attempts=attempts
            )

    def restore(self, job_id: str) -> Job:
        with self.lock:
            row = self.db.row(job_id)
            deleted = row["deleted_at"] if row else None
            if deleted is None or time.time() - deleted > self.purge_after:
                raise missing()
            self.db.update(job_id, deleted_at=None)
            job = self.publish(job_id)
        self._wake.set()
        return job

    def purge(self, older_than: float | None = None) -> None:
        with self.lock:
            age = self.purge_after if older_than is None else older_than
            for job_id in self.db.expired(age):
                if self.tokens(job_id):
                    continue
                shutil.rmtree(self.folder(job_id), ignore_errors=True)
                # Windows keeps a file that is still being streamed; try again next round.
                if not self.folder(job_id).exists():
                    self.db.erase(job_id)

    def _janitor(self) -> None:
        while not self._stop.wait(min(1.0, self.purge_after / 2)):
            try:
                self.purge()
            except Exception:
                log.exception("purge failed")

    # The worker thread

    def _work(self) -> None:
        while not self._stop.is_set():
            self._wake.clear()
            try:
                token = self._claim()
                if token:
                    self._run(token)
                    continue
            except Exception:
                log.exception("queue error")
            self._wake.wait(1.0)

    def _claim(self, urgent: bool = False) -> Token | None:
        """Start what is next in line. `urgent` is what a screen reading makes way for."""
        only = "AND 'queued' IN (status, translation) " if urgent else ""
        with self.lock:
            # Asked every second while idle, so it reads only the jobs that are waiting.
            # Transcripts first, then translations, then the text on screen.
            rows = self.db.rows(
                f"deleted_at IS NULL AND {ACTIVE} AND (status = 'queued' OR "
                f"(status = 'done' AND 'queued' IN (translation, screen))) {only}ORDER BY "
                "CASE WHEN status = 'queued' THEN 0 WHEN translation = 'queued' THEN 1 "
                "ELSE 2 END, queued_at, rowid LIMIT 1",
                index="jobs_busy",
            )
            if not rows:
                return None
            row = rows[0]
            fields = {"attempts": row["attempts"] + 1}
            if row["status"] == "done" and row["translation"] == "queued":
                fields |= {"translation": "running", "translation_progress": None}
                task = "translate"
            elif row["status"] == "done":
                fields |= {
                    "screen": "running",
                    "screen_progress": None,
                    "screen_error": None,
                }
                task = "screen"
            else:
                status = "transcribing" if self._on_disk(row) else "downloading"
                fields |= {"status": status, "progress": None, "error": None}
                task = "transcribe"
            self.db.update(row["id"], **fields)
            self.running = Token(row["id"], task)
            self.publish(row["id"])
            return self.running

    def _run(self, token: Token) -> None:
        try:
            if token.task == "translate":
                self._translate(token)
            elif token.task == "screen":
                self._screen(token)
            else:
                self._process(token)
        except Cancelled:
            self._interrupted(token)
        except Exception as exc:  # noqa: BLE001 - nothing may kill the queue thread
            if token.cancel.is_set() or self._stop.is_set():
                self._interrupted(token)
            else:
                self._failed(token, exc)
        finally:
            with self.lock:
                self.running = None
                self.live = None

    def _make_way(self, token: Token) -> None:
        """Do what is more urgent first. Called between two pictures of a video."""
        with self.lock:
            if self._cancelled(token) or not self._claim(urgent=True):
                return
            self.paused, live = token, self.live
            self.live = None
        try:
            while self.running:
                self._run(self.running)
                if not self._stop.is_set():
                    self._claim(urgent=True)
        finally:
            with self.lock:
                self.running, self.paused, self.live = token, None, live

    def _cancelled(self, token: Token) -> bool:
        return token.cancel.is_set() or self._stop.is_set()

    def _update(self, token: Token, **fields) -> None:
        """Write from the worker thread, unless the job was cancelled meanwhile."""
        with self.lock:
            if self._cancelled(token):
                raise Cancelled
            self.db.update(token.job_id, **fields)
            self.publish(token.job_id)

    def _progress(self, token: Token, column: str) -> Callable[[float | None], None]:
        throttle = Throttle()

        def report(value: float | None) -> None:
            if throttle.ready() and not self._cancelled(token):
                self._update(token, **{column: value})

        return report

    def _interrupted(self, token: Token) -> None:
        with self.lock:
            row = self.db.row(token.job_id)
            if row is None:
                return
            if token.task == "transcribe" and not fetched(row):
                shutil.rmtree(self.folder(token.job_id), ignore_errors=True)
            if token.cancel.is_set():
                return  # cancel() already wrote the new state
            if self._stop.is_set():
                # A clean shutdown is not a failed attempt; recover() requeues the job.
                self.db.update(token.job_id, attempts=max(row["attempts"] - 1, 0))
            else:
                self._cancel(row)
                self.publish(token.job_id)

    def _failed(self, token: Token, exc: Exception) -> None:
        if isinstance(exc, AppError):
            error = exc.as_dict()
        elif token.task == "screen":
            log.error("job %s failed", token.job_id, exc_info=exc)
            error = AppError(
                "internal",
                "The text in the video could not be read.",
                "Try again. The worker log has the details.",
            ).as_dict()
        else:
            log.error("job %s failed", token.job_id, exc_info=exc)
            error = AppError(
                "transcription_failed" if token.task == "translate" else "internal",
                "Something went wrong while working on this job.",
                "Retry it. The worker log has the details.",
            ).as_dict()
        with self.lock:
            row = self.db.row(token.job_id)
            if row is None or self._cancelled(token):
                return
            if token.task == "translate":
                self.db.update(token.job_id, translation="error", translation_progress=None,
                               error=error)  # fmt: skip
            elif token.task == "screen":
                # The transcript is fine, so this never touches status or error.
                self.db.update(token.job_id, screen="error", screen_progress=None,
                               screen_error=error)  # fmt: skip
            else:
                if not fetched(row):
                    shutil.rmtree(self.folder(token.job_id), ignore_errors=True)
                self.db.update(token.job_id, status="error", progress=None, error=error)
            self.publish(token.job_id)

    def _download(self, token: Token, row) -> None:
        folder = self.folder(token.job_id)
        shutil.rmtree(folder, ignore_errors=True)
        folder.mkdir(parents=True)
        items = self.engine.fetch(
            row["url"],
            folder,
            self._progress(token, "progress"),
            lambda: self._cancelled(token),
            on_sound=lambda: self._preload(token),
        )
        if not items:
            raise AppError(
                "image_only",
                "This post has no video or picture that can be used.",
                "Paste the link of a reel, or of a post with pictures or videos.",
            )
        with self.lock:
            if self._cancelled(token):
                raise Cancelled
            if row["item_index"] is not None:
                # One part of an already split post: take only that one.
                wanted = self._same_item(row, items)
                others = [item for item in items if item is not wanted]
                self.db.update(token.job_id, **self._media_fields(token.job_id, wanted))
                self._drop_copied(token.job_id, wanted, others)
                self.publish(token.job_id)
            else:
                self._fan_out(token.job_id, row, items)

    def _same_item(self, row, items: list):
        """Find the part of a re-fetched post that this job was made from."""
        if row["slides"]:
            pictures = [item for item in items if item.slides]
            return pictures[0] if pictures else items[0]
        videos = [item for item in items if not item.slides]
        # A version that ignored pictures counted only the videos.
        if len(items) != row["item_count"] and len(videos) == row["item_count"]:
            return videos[row["item_index"] - 1]
        same = [item for item in videos if item.index == row["item_index"]]
        return (same or videos or items)[0]

    def _fan_out(self, job_id: str, row, items: list) -> None:
        many = len(items) > 1
        first, *rest = items
        added = []
        with self.db.tx():
            for item in rest:
                sibling = uuid.uuid4().hex
                self.db.insert(
                    id=sibling, kind=row["kind"], url=row["url"], status="queued",
                    item_index=item.index, item_count=item.count,
                    created_at=row["created_at"], queued_at=row["queued_at"],
                    folder_id=self.db.row(job_id)["folder_id"],
                    **self._media_fields(sibling, item),
                )  # fmt: skip
                added.append(sibling)
            self.db.update(
                job_id,
                item_index=first.index if many else None,
                item_count=first.count if many else None,
                **self._media_fields(job_id, first),
            )
        self._drop_copied(job_id, first, rest)
        for changed in (job_id, *added):
            self.publish(changed)

    def _drop_copied(self, job_id: str, first, rest: list) -> None:
        def files(item) -> list:
            found = (item.audio_path, item.thumbnail_path, *item.slides)
            return [p for p in (*found, getattr(item, "entry_path", None)) if p]

        keep = {Path(p).resolve() for p in files(first)}
        folder = self.folder(job_id).resolve()
        copied = [p for item in rest for p in files(item)]
        for path in (Path(p).resolve() for p in copied):
            if path.parent == folder and path not in keep:
                path.unlink(missing_ok=True)

    def _preload(self, token: Token) -> None:
        """The post has sound: load the model while it is still downloading."""
        # A model that is not on disk yet is fetched in turn, with its progress shown.
        if (
            not self._cancelled(token)
            and self.engine.model_state("transcribe") == "ready"
        ):
            self.engine.preload(lambda: self._cancelled(token))

    def _ensure_model(self, token: Token, name: str) -> None:
        if self.engine.model_state(name) == "ready":
            return
        throttle = Throttle()

        def publish(state: str, progress: float | None = None) -> None:
            self.hub.publish(
                "model", {"name": name, "state": state, "progress": progress}
            )

        def report(value: float | None) -> None:
            # Raising here is how a download is stopped; the partial files are kept.
            if self._cancelled(token):
                raise Cancelled
            if throttle.ready():
                publish("downloading", value)

        publish("downloading")
        try:
            self.engine.ensure_model(name, report)
        except (AppError, Cancelled):
            publish("missing")
            raise
        except Exception as exc:
            publish("missing")
            log.error("model %s download failed", name, exc_info=exc)
            raise AppError(
                "model_download_failed",
                "The speech model could not be downloaded.",
                "Check your connection, then retry.",
            ) from exc
        publish("ready")
        if self._cancelled(token):
            raise Cancelled

    def _live_lines(self, token: Token, lang: str) -> Callable[[object], None]:
        def on_segment(segment) -> None:
            with self.lock:
                if not self._cancelled(token):
                    data = to_segment(segment).model_dump()
                    # A fresh dict each time: snapshots may still be holding the old one.
                    heard = self.live["segments"] if self.live else []
                    self.live = {
                        "jobId": token.job_id,
                        "lang": lang,
                        "segments": [s for s in heard if s["id"] < data["id"]] + [data],
                    }
                    self.hub.publish(
                        "segment",
                        {"jobId": token.job_id, "lang": lang, "segment": data},
                    )

        return on_segment

    def _recognise(
        self, token: Token, audio: Path, task: str, language: str | None, column: str
    ) -> list[Segment]:
        lang = "english" if task == "translate" else "original"
        self._ensure_model(token, task)

        def on_info(detected: str, device: str) -> None:
            if task == "transcribe":
                self._update(token, language=detected, device=device)

        segments = self.engine.transcribe(
            audio, task, language, self._live_lines(token, lang), self._progress(token, column), on_info,
            lambda: self._cancelled(token),
        )  # fmt: skip
        return [to_segment(s) for s in segments]

    def _process(self, token: Token) -> None:
        row = self.db.row(token.job_id)
        if not self._on_disk(row):
            if row["kind"] == "file":
                raise AppError(
                    "unsupported_file", "The uploaded file is gone.", "Upload it again."
                )
            self._download(token, row)
            row = self.db.row(token.job_id)
        if row["slides"]:
            self._read_slides(token, row)
            return
        audio = self.file(row, "audio_file")
        if audio is None:
            raise AppError(
                "no_audio", "This video has no audio track.", "Try another video."
            )
        self._update(token, status="transcribing", progress=None)
        segments = self._recognise(token, audio, "transcribe", None, "progress")
        # A language guessed from silence or music means nothing.
        self._finish(token, segments, {} if segments else {"language": None})

    def _read_slides(self, token: Token, row) -> None:
        pictures = self.slide_files(row)
        if pictures is None:
            raise AppError(
                "not_found",
                "The pictures are no longer on disk.",
                "Add the post again.",
            )
        self._update(token, status="transcribing", progress=None)
        segments = self.engine.read_slides(
            pictures,
            self._live_lines(token, "original"),
            self._progress(token, "progress"),
            lambda: self._cancelled(token),
        )
        self._finish(token, [to_segment(s) for s in segments], {})

    def _finish(self, token: Token, segments: list[Segment], extra: dict) -> None:
        with self.lock:
            if self._cancelled(token):
                raise Cancelled
            row = self.db.row(token.job_id)
            if (
                row["kind"] == "instagram"
                and not row["slides"]
                and row["duration"] is not None
                and row["duration"] <= SCREEN_AUTO
            ):
                # Read afterwards, so the transcript is not kept waiting.
                extra = extra | {"screen": "queued", "queued_at": now()}
            with self.db.tx():
                self.db.replace_segments(token.job_id, "original", segments)
                self.db.update(
                    token.job_id, status="done", progress=None, error=None, attempts=0,
                    **extra,
                )  # fmt: skip
            self.publish(token.job_id)

    def _translate(self, token: Token) -> None:
        row = self.db.row(token.job_id)
        audio = self.file(row, "audio_file")
        if audio is None:
            raise AppError(
                "not_found", "The audio is no longer on disk.", "Add the video again."
            )
        segments = self._recognise(
            token, audio, "translate", row["language"], "translation_progress"
        )
        for segment in segments:
            segment.words = []
        with self.lock:
            if self._cancelled(token):
                raise Cancelled
            with self.db.tx():
                self.db.replace_segments(token.job_id, "english", segments)
                self.db.update(token.job_id, translation="done", translation_progress=None,
                               error=None, attempts=0)  # fmt: skip
            self.publish(token.job_id)

    def _screen(self, token: Token) -> None:
        row = self.db.row(token.job_id)
        report = self._progress(token, "screen_progress")

        def fetching(value: float | None) -> None:
            if value is not None:
                report(value * FETCH_SHARE)

        def cancelled() -> bool:
            return self._cancelled(token)

        def between() -> bool:
            self._make_way(token)
            return self._cancelled(token)

        self._discard_video(token.job_id)
        try:
            video = self.engine.fetch_video(
                row["url"], self.folder(token.job_id), row["item_index"],
                row["source_id"], fetching, cancelled,
            )  # fmt: skip
            segments = self.engine.read_screen(
                video,
                self._live_lines(token, "screen"),
                lambda value: report(FETCH_SHARE + value * (1 - FETCH_SHARE)),
                between,
            )
        finally:
            self._discard_video(token.job_id)
        with self.lock:
            if self._cancelled(token):
                raise Cancelled
            with self.db.tx():
                segments = [to_segment(s) for s in segments]
                self.db.replace_segments(token.job_id, "screen", segments)
                self.db.update(token.job_id, screen="done", screen_progress=None,
                               screen_error=None, attempts=0)  # fmt: skip
            self._read_before.discard(token.job_id)
            self.publish(token.job_id)
