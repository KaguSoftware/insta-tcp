"""Get the audio of an Instagram post, or of a file the user dropped in."""

import logging
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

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

log = logging.getLogger(__name__)


@dataclass
class MediaItem:
    source_id: str
    index: int  # 1-based among the videos of the post
    count: int
    title: str | None
    author: str | None
    caption: str | None
    duration: float | None
    audio_path: Path
    thumbnail_path: Path | None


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
        "progress_hooks": [hook],
    }


def fetch(
    url: str,
    dest: Path,
    on_progress: Callable[[float | None], None],
    cancelled: Callable[[], bool],
) -> list[MediaItem]:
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
            # Unprocessed, so that image slides can be dropped before yt-dlp
            # fails the whole carousel over them.
            post = ydl.extract_info(url, download=False, process=False)
            check()
            entries = (
                list(post["entries"]) if post.get("_type") == "playlist" else [post]
            )
            videos = [e for e in entries if e.get("formats")]
            if not videos:
                raise errors_map.error("image_only")
            position["count"] = len(videos)
            items = []
            for number, entry in enumerate(videos):
                position["item"] = number
                item = _fetch_video(ydl, url, post, entry, dest, number + 1)
                check()
                if item:
                    items.append(item)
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
    for leftover in dest.glob("source-*"):
        leftover.unlink(missing_ok=True)


def _fetch_video(ydl, url, post, entry, dest: Path, number: int) -> MediaItem | None:
    """Download one video; None if it turns out to be silent."""
    covers = entry.get("thumbnails") or []
    cover = covers[-1].get("url") if covers else entry.get("thumbnail")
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
    author = entry.get("channel") or post.get("channel") or entry.get("uploader")
    return MediaItem(
        source_id=str(entry.get("id") or post.get("id")),
        index=number,
        count=1,
        title=_short(caption) or author,
        author=author,
        caption=caption,
        duration=probe.duration or entry.get("duration"),
        audio_path=audio,
        thumbnail_path=thumbnail.save(cover, dest / f"thumb-{number}.jpg"),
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
            ffmpeg.convert(
                path,
                cover,
                "-map", "0:V:0", "-frames:v", "1", "-vf", "scale='min(720,iw)':-2",
                seek=min(1.0, (probe.duration or 0) / 10),
            )  # fmt: skip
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
