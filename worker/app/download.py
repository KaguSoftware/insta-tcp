"""Get the sound and pictures of an Instagram post, a YouTube video or a dropped file."""

import json
import logging
import os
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

__all__ = ["MediaItem", "fetch", "fetch_video", "normalise_url", "probe_upload"]

TITLE_LENGTH = 80
MAX_UPLOAD = 2 * 1024**3
PICTURE_TRIES = 3
RETRY_PAUSE = 1.0  # seconds, longer after each failure
MAX_VIDEO = 4 * 3600  # seconds
SCREEN_AUTO = 600  # seconds: the longest video whose text is read without being asked
COVER_TRIES = 8  # YouTube lists sizes that a video may not have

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
    entry_path: Path | None = None  # what yt-dlp said, kept for fetch_video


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


def _options(dest: Path, hook, youtube: bool = False) -> dict:
    node = os.environ.get("INSA_NODE")
    return {
        # Sound only, and m4a first: then nothing has to be converted.
        "format": "bestaudio[ext=m4a]/bestaudio/best" if youtube else "bestaudio/best",
        "outtmpl": str(dest / "source-%(autonumber)s.%(ext)s"),
        "allowed_extractors": ["^Instagram$", "^Youtube$"],
        "noplaylist": True,
        "cachedir": False,
        # YouTube needs a JavaScript program: our own, as Node.js. The solving script
        # comes with the yt-dlp-ejs package, so nothing is ever fetched to run.
        "js_runtimes": {"node": {"path": node} if node else {}},
        "remote_components": [],
        "quiet": True,
        "noprogress": True,
        "logger": _Log(),
        "overwrites": True,
        "socket_timeout": 20,
        "retries": 3,
        "fragment_retries": 3,
        "extractor_retries": 2,
        # Without this a post that is one picture fails as having no video.
        # A YouTube video is never a picture, and its reason for refusing must show.
        "ignore_no_formats_error": not youtube,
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
    youtube = links.is_youtube(url)
    site = "YouTube" if youtube else "Instagram"
    dest.mkdir(parents=True, exist_ok=True)
    position = {"item": 0, "count": 1}

    def report(part: float | None) -> None:
        if part is not None:
            part = (position["item"] + part) / position["count"]
        on_progress(part)

    hook = _hook(check, report)

    check()
    on_progress(None)
    try:
        with YoutubeDL(_options(dest, hook, youtube)) as ydl:
            # Unprocessed, so that we decide what to do with each picture and video
            # before yt-dlp fails a whole carousel over one of them.
            post = ydl.extract_info(url, download=False, process=False)
            # Only for reading the post: a video that cannot be had must still fail.
            ydl.params["ignore_no_formats_error"] = False
            check()
            if youtube:
                _refuse(post)
            entries = _entries(post)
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
                    saved = None if youtube else _keep_entry(entry, dest, videos)
                    item = _fetch_sound(ydl, url, post, entry, dest, videos)
                    check()
                    if saved:
                        if item and item.duration and item.duration <= SCREEN_AUTO:
                            item.entry_path = saved
                        else:
                            saved.unlink(missing_ok=True)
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
        raise errors_map.from_exception(exc, site) from exc

    if not items:
        raise errors_map.error("no_audio")
    for number, item in enumerate(items, start=1):
        item.index, item.count = number, len(items)
    on_progress(1.0)
    return items


def fetch_video(
    url: str,
    dest: Path,
    item_index: int | None,
    source_id: str | None,
    on_progress: Callable[[float | None], None],
    cancelled: Callable[[], bool],
) -> Path:
    """The pictures of one video, at most 720p, for reading the text shown in it."""

    def check() -> None:
        if cancelled():
            raise Cancelled

    url = normalise_url(url)
    if links.is_share(url):
        url = links.resolve_share(url, check)
    youtube = links.is_youtube(url)
    dest.mkdir(parents=True, exist_ok=True)
    options = _options(dest, _hook(check, on_progress), youtube) | {
        "format": "bv/b",
        # "res" is the shorter side, so an upright 720x1280 counts as 720p.
        "format_sort": ["res:720", "vcodec:h264"],
        "outtmpl": str(dest / "video-%(autonumber)s.%(ext)s"),
    }
    check()
    try:
        with YoutubeDL(options) as ydl:
            # What the first fetch was told, so that Instagram is not asked twice.
            for saved in dest.glob("entry-*.json"):
                try:
                    entry = json.loads(saved.read_text(encoding="utf-8"))
                    if source_id is None or str(entry.get("id")) == source_id:
                        ydl.params["ignore_no_formats_error"] = False
                        video = _download(ydl, url, entry, youtube)
                        saved.unlink(missing_ok=True)
                        return video
                except (YoutubeDLError, OSError, KeyError, ValueError):
                    check()
                    log.info("the saved addresses no longer work", exc_info=True)
                    _discard_videos(dest)
                saved.unlink(missing_ok=True)
            ydl.params["ignore_no_formats_error"] = not youtube
            post = ydl.extract_info(url, download=False, process=False)
            ydl.params["ignore_no_formats_error"] = False
            check()
            if youtube:
                _refuse(post)
            entry = _pick(post, item_index, source_id)
            return _download(ydl, url, entry, youtube)
    except (Cancelled, AppError):
        _discard_videos(dest)
        raise
    except (YoutubeDLError, OSError, KeyError, ValueError) as exc:
        _discard_videos(dest)
        check()
        log.warning("fetch of the video of %s failed", url, exc_info=True)
        site = "YouTube" if youtube else "Instagram"
        raise errors_map.from_exception(exc, site) from exc


def _hook(check, report) -> Callable[[dict], None]:
    def hook(status: dict) -> None:
        check()
        total = status.get("total_bytes") or status.get("total_bytes_estimate")
        if status["status"] == "downloading" and total:
            report(min(status.get("downloaded_bytes", 0) / total, 1.0))
        elif status["status"] == "downloading":
            report(None)

    return hook


def _entries(post: dict) -> list[dict]:
    return list(post["entries"]) if post.get("_type") == "playlist" else [post]


def _refuse(post: dict) -> None:
    """Turn away, before anything is downloaded, what YouTube must not give us."""
    kind = post.get("_type")
    if kind in ("url", "url_transparent"):  # a paid video hands over its trailer
        raise errors_map.error("private_or_removed", "YouTube")
    live = post.get("live_status") in ("is_live", "is_upcoming", "post_live")
    if live or post.get("is_live"):
        raise errors_map.error("live", "YouTube")
    if (post.get("duration") or 0) > MAX_VIDEO:
        raise errors_map.error("too_long", "YouTube")
    if kind == "playlist" or not post.get("formats"):
        raise errors_map.error("extractor_outdated", "YouTube")


def _pick(post: dict, item_index: int | None, source_id: str | None) -> dict:
    """The video of a post that a job was made from."""
    entries = _entries(post)
    videos = [e for e in entries if e.get("formats")]
    if source_id is not None:
        for entry in videos:
            if str(entry.get("id") or post.get("id")) == source_id:
                return entry
    elif videos:
        # A job from before ids were kept: the slides, if any, were counted first.
        number = (item_index or 1) - 1 - (len(videos) < len(entries))
        return videos[min(max(number, 0), len(videos) - 1)]
    raise errors_map.error("private_or_removed")


def _download(ydl, url: str, entry: dict, youtube: bool) -> Path:
    result = _process(ydl, url, entry, youtube)
    return Path(result["requested_downloads"][0]["filepath"])


def _process(ydl, url: str, entry: dict, youtube: bool) -> dict:
    name = "Youtube" if youtube else "Instagram"
    extra = {"extractor": name, "extractor_key": name, "webpage_url": url}
    return ydl.process_ie_result(entry, download=True, extra_info=extra)


def _keep_entry(entry: dict, dest: Path, number: int) -> Path | None:
    """Note down where the video is, before yt-dlp adds its own things to it."""
    wanted = ("id", "title", "duration", "formats", "http_headers")
    path = dest / f"entry-{number}.json"
    try:
        data = json.dumps({key: entry[key] for key in wanted if key in entry})
        path.write_text(data, encoding="utf-8")
    except (TypeError, ValueError, OSError):
        log.info("could not keep what the site said", exc_info=True)
        return None
    return path


def _discard_videos(dest: Path) -> None:
    for leftover in dest.glob("video-*"):
        leftover.unlink(missing_ok=True)


def _discard_sources(dest: Path) -> None:
    for pattern in ("source-*", "slide-*", "entry-*"):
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


def _youtube_cover(result: dict, entry: dict, target: Path) -> Path | None:
    """The best picture there is: yt-dlp lists them worst first."""
    listed = result.get("thumbnails") or entry.get("thumbnails") or []
    urls = [t.get("url") for t in reversed(listed)]
    urls = [url for url in urls if url and thumbnail.allowed(url)]
    for url in urls[:COVER_TRIES]:
        if saved := thumbnail.save(url, target):
            return saved
    return None


def _fetch_sound(ydl, url, post, entry, dest: Path, number: int) -> MediaItem | None:
    """Download one video's sound; None if it turns out to be silent."""
    youtube = links.is_youtube(url)
    result = _process(ydl, url, entry, youtube)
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
    target = dest / f"thumb-{number}.jpg"
    if youtube:
        title = _short(entry.get("title"))
        cover = _youtube_cover(result, entry, target)
    else:
        title = _short(caption)
        cover = thumbnail.save(_cover(entry), target)
    return MediaItem(
        source_id=str(entry.get("id") or post.get("id")),
        index=number,
        count=1,
        title=title or author,
        author=author,
        caption=caption,
        duration=probe.duration or entry.get("duration"),
        audio_path=audio,
        thumbnail_path=cover,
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
