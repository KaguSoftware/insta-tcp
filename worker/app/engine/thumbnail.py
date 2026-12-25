import logging
from collections.abc import Callable
from pathlib import Path
from urllib.parse import urlsplit

from curl_cffi import requests

from .. import ffmpeg

MAX_BYTES = 5 * 1024 * 1024
MAX_SLIDE_BYTES = 30 * 1024 * 1024
CDN_SUFFIXES = (".cdninstagram.com", ".fbcdn.net")
HOSTS = {"i.ytimg.com"}  # YouTube's pictures, by their whole name

log = logging.getLogger(__name__)


def allowed(url: str) -> bool:
    parts = urlsplit(url)
    host = parts.netloc.lower()
    return (
        parts.scheme == "https"
        and (host in HOSTS or host.endswith(CDN_SUFFIXES))
        and ("@" not in host and ":" not in host)
    )


class Unusable(Exception):
    """The server answered, but not with a picture we can take."""

    def __init__(self, status: int | None = None) -> None:
        super().__init__(f"HTTP {status}" if status else "not a usable picture")
        self.status = status


def fetch(
    url: str | None,
    target: Path,
    max_bytes: int = MAX_BYTES,
    check: Callable[[], None] = lambda: None,
) -> Path:
    """Fetch one of Instagram's or YouTube's pictures and save it as a JPEG.

    Raises Unusable, requests.RequestsError, ffmpeg.FfmpegError or OSError.
    check() is called while the data arrives and may raise to stop it.
    """
    if not url or not allowed(url):
        raise Unusable
    raw = target.with_suffix(".img")
    try:
        check()
        response = requests.get(
            url, allow_redirects=False, impersonate="chrome", timeout=20, stream=True
        )
        try:
            if response.status_code != 200:
                raise Unusable(response.status_code)
            data = bytearray()
            for chunk in response.iter_content():
                check()
                data += chunk
                if len(data) > max_bytes:
                    raise Unusable
        finally:
            response.close()
        if data.startswith(b"\xff\xd8\xff"):
            target.write_bytes(data)
        else:
            raw.write_bytes(data)
            ffmpeg.picture(raw, target)
    finally:
        raw.unlink(missing_ok=True)
    return target


def save(url: str | None, target: Path) -> Path | None:
    """Fetch a post's cover image. A missing thumbnail is not an error."""
    try:
        return fetch(url, target)
    except Unusable:
        return None
    except (requests.RequestsError, ffmpeg.FfmpegError, OSError):
        log.warning("could not save the thumbnail", exc_info=True)
        return None
