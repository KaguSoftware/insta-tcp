"""Get the audio and pictures of an Instagram post, or of a file the user dropped in."""

import logging
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath

from curl_cffi import requests
from yt_dlp import YoutubeDL
from yt_dlp.utils import YoutubeDLError

from . import ffmpeg
from .engine import errors_map, links, thumbnail
from .engine.links import normalise_url
from .engine.playback import make_playable
from .errors import AppError, Cancelled

__all__ = ["MediaItem", "fetch", "normalise_url", "probe_upload"]

TITLE_LENGTH = 80
MAX_UPLOAD = 2 * 1024**3
PICTURE_TRIES = 3
RETRY_PAUSE = 1.0  # seconds, longer after each failure

log = logging.getLogger(__name__)


@dataclass
class MediaItem:
    source_id: str
    index: int  # 1-based among the items made from the post
    count: int
    title: str | None
    author: str | None
    caption: str | None
    duration: float | None
    audio_path: Path | None  # None for slides
    thumbnail_path: Path | None
    slides: list[Path] = field(default_factory=list)  # empty for sound


class _Log:
    """yt-dlp's chatter goes to our log, never to the console or the user."""

    def debug(self, message: str) -> None:
        log.debug(message)

    info = debug

    def warning(self, message: str) -> None:
        log.info(message)

    def error(self, message: str) -> None:
        log.warning(message)


def _short(text: str | None) -> str | None:
    line = next((s.strip() for s in (text or "").splitlines() if s.strip()), None)
    if line and len(line) > TITLE_LENGTH:
        line = line[: TITLE_LENGTH - 1].rstrip() + "…"
    return line


def _options(dest: Path, hook) -> dict:
    return {
        "format": "bestaudio/best",
        "outtmpl": str(dest / "source-%(autonumber)s.%(ext)s"),
        "allowed_extractors": ["^Instagram$"],
        "cachedir": False,
        "quiet": True,
        "noprogress": True,
        "logger": _Log(),
        "overwrites": True,
        "socket_timeout": 20,
        "retries": 3,
        "fragment_retries": 3,
        "extractor_retries": 2,
        # Without this a post that is one picture fails as having no video.
        "ignore_no_formats_error": True,
        "progress_hooks": [hook],
    }


def fetch(
    url: str,
    dest: Path,
    on_progress: Callable[[float | None], None],
    cancelled: Callable[[], bool],
    on_sound: Callable[[], None] | None = None,
) -> list[MediaItem]:
    """on_sound is called before a download that is known to have sound."""

    def check() -> None:
        if cancelled():
            raise Cancelled

    url = normalise_url(url)
    if links.is_share(url):
        url = links.resolve_share(url, check)
    dest.mkdir(parents=True, exist_ok=True)
    position = {"item": 0, "count": 1}

    def hook(status: dict) -> None:
        check()
        total = status.get("total_bytes") or status.get("total_bytes_estimate")
        if status["status"] == "downloading" and total:
            part = min(status.get("downloaded_bytes", 0) / total, 1.0)
            on_progress((position["item"] + part) / position["count"])
        elif status["status"] == "downloading":
            on_progress(None)

    check()
    on_progress(None)
    try:
        with YoutubeDL(_options(dest, hook)) as ydl:
            # Unprocessed, so that we decide what to do with each picture and video
            # before yt-dlp fails a whole carousel over one of them.
            post = ydl.extract_info(url, download=False, process=False)
            # Only for reading the post: a video that cannot be had must still fail.
            ydl.params["ignore_no_formats_error"] = False
            check()
            entries = (
                list(post["entries"]) if post.get("_type") == "playlist" else [post]
            )
            pictured = any(not e.get("formats") and _cover(e) for e in entries)
            if not pictured:
                entries = [e for e in entries if e.get("formats")]
                if not entries:
                    raise errors_map.error("image_only")
            position["count"] = len(entries)
            items: list[MediaItem] = []
            slides: list[Path] = []
            videos = 0
            for number, entry in enumerate(entries):
                position["item"] = number
                if entry.get("formats"):
                    videos += 1
                    if on_sound and _has_sound(entry):
                        on_sound()
                        on_sound = None
                    item = _fetch_video(ydl, url, post, entry, dest, videos)
                    check()
                    if item:
                        items.append(item)
                        continue
                    if not pictured:
                        continue
                # A picture, or a silent video among pictures: its cover.
                slides.append(_fetch_slide(_cover(entry), dest, len(slides) + 1, check))
                on_progress((number + 1) / len(entries))
            if slides:
                items.insert(0, _slides_item(post, entries[0], slides))
    except (Cancelled, AppError):
        _discard_sources(dest)
        raise
    except (YoutubeDLError, ffmpeg.FfmpegError, OSError, KeyError, ValueError) as exc:
        _discard_sources(dest)
        check()
        log.warning("fetch of %s failed", url, exc_info=True)
        raise errors_map.from_exception(exc) from exc

    if not items:
        raise errors_map.error("no_audio")
    for number, item in enumerate(items, start=1):
        item.index, item.count = number, len(items)
    on_progress(1.0)
    return items


def _discard_sources(dest: Path) -> None:
    for pattern in ("source-*", "slide-*"):
        for leftover in dest.glob(pattern):
            leftover.unlink(missing_ok=True)


def _has_sound(entry: dict) -> bool:
    """Only True when a format says so: a silent video's formats name no audio codec."""
    return any(
        f.get("acodec") not in (None, "none") for f in entry.get("formats") or []
    )


def _cover(entry: dict) -> str | None:
    """The largest picture of an entry: the picture itself, or a video's cover."""
    covers = entry.get("thumbnails") or []
    return covers[-1].get("url") if covers else entry.get("thumbnail")


def _fetch_slide(url: str | None, dest: Path, number: int, check) -> Path:
    """Fetch one picture. A slide is never silently left out: this raises instead."""
    target = dest / f"slide-{number}.jpg"
    for attempt in range(1, PICTURE_TRIES + 1):
        try:
            return thumbnail.fetch(url, target, thumbnail.MAX_SLIDE_BYTES, check)
        except (thumbnail.Unusable, requests.RequestsError, ffmpeg.FfmpegError) as exc:
            log.warning("slide %d, try %d failed: %s", number, attempt, exc)
            if attempt == PICTURE_TRIES:
                raise _slide_error(exc, number) from exc
        for _ in range(int(attempt * RETRY_PAUSE * 10)):
            check()
            time.sleep(0.1)
    raise AssertionError("unreachable")


def _slide_error(exc: Exception, number: int) -> AppError:
    message = f"Picture {number} of this post could not be saved."
    if isinstance(exc, ffmpeg.FfmpegError):
        return AppError(
            "internal", message, "Retry. If it fails again, restart the app."
        )
    if isinstance(exc, thumbnail.Unusable):
        if exc.status == 429:
            code = "rate_limited"
        elif exc.status and exc.status >= 500:
            code = "network"
        else:
            code = "extractor_outdated"
    else:
        code = "network"
    mapped = errors_map.error(code)
    return AppError(mapped.code, message, mapped.hint, mapped.status)


def _author(post: dict, entry: dict) -> str | None:
    return entry.get("channel") or post.get("channel") or entry.get("uploader")


def _slides_item(post: dict, entry: dict, slides: list[Path]) -> MediaItem:
    caption = post.get("description") or entry.get("description") or None
    author = _author(post, entry)
    return MediaItem(
        source_id=str(post.get("id") or entry.get("id")),
        index=1,
        count=1,
        title=_short(caption) or author,
        author=author,
        caption=caption,
        duration=None,
        audio_path=None,
        thumbnail_path=slides[0],
        slides=slides,
    )


def _fetch_video(ydl, url, post, entry, dest: Path, number: int) -> MediaItem | None:
    """Download one video; None if it turns out to be silent."""
    result = ydl.process_ie_result(
        entry,
        download=True,
        extra_info={
            "extractor": "Instagram",
            "extractor_key": "Instagram",
            "webpage_url": url,
        },
    )
    source = Path(result["requested_downloads"][0]["filepath"])
    try:
        probe = ffmpeg.probe(source)
        if not probe.audio_codec:
            return None
        audio = make_playable(source, probe, dest / f"audio-{number}")
    finally:
        source.unlink(missing_ok=True)

    caption = entry.get("description") or post.get("description") or None
    author = _author(post, entry)
    return MediaItem(
        source_id=str(entry.get("id") or post.get("id")),
        index=number,
        count=1,
        title=_short(caption) or author,
        author=author,
        caption=caption,
        duration=probe.duration or entry.get("duration"),
        audio_path=audio,
        thumbnail_path=thumbnail.save(_cover(entry), dest / f"thumb-{number}.jpg"),
    )


def probe_upload(path: Path, original_name: str) -> MediaItem:
    unsupported = AppError(
        "unsupported_file",
        "No audio could be read from this file.",
        "Drop in a video or audio file that has sound.",
        422,
    )
    if path.stat().st_size > MAX_UPLOAD:
        raise AppError(
            "file_too_large",
            "This file is larger than 2 GB.",
            "Trim or compress it first.",
            413,
        )
    try:
        probe = ffmpeg.probe(path)
        if not probe.audio_codec:
            raise unsupported
        audio = make_playable(path, probe, path.with_name("audio-1"))
    except ffmpeg.FfmpegError:
        raise unsupported from None

    cover = None
    if probe.has_video:
        cover = path.with_name("thumb-1.jpg")
        try:
            seek = min(1.0, (probe.duration or 0) / 10)
            ffmpeg.picture(path, cover, seek=seek, max_width=720)
        except ffmpeg.FfmpegError:
            cover = None
        if cover and not cover.is_file():
            cover = None

    name = PurePosixPath(original_name.replace("\\", "/")).name
    return MediaItem(
        source_id=path.stem,
        index=1,
        count=1,
        title=_short(name),
        author=None,
        caption=None,
        duration=probe.duration,
        audio_path=audio,
        thumbnail_path=cover,
    )
