import logging
from pathlib import Path
from urllib.parse import urlsplit

from curl_cffi import requests

from .. import ffmpeg

MAX_BYTES = 5 * 1024 * 1024
CDN_SUFFIXES = (".cdninstagram.com", ".fbcdn.net")

log = logging.getLogger(__name__)


def allowed(url: str) -> bool:
    parts = urlsplit(url)
    return (
        parts.scheme == "https"
        and parts.netloc.lower().endswith(CDN_SUFFIXES)
        and ("@" not in parts.netloc and ":" not in parts.netloc)
    )


def save(url: str | None, target: Path) -> Path | None:
    """Fetch a post's cover image as a JPEG. A missing thumbnail is not an error."""
    if not url or not allowed(url):
        return None
    raw = target.with_suffix(".img")
    try:
        response = requests.get(
            url, allow_redirects=False, impersonate="chrome", timeout=20, stream=True
        )
        try:
            if response.status_code != 200:
                return None
            data = bytearray()
            for chunk in response.iter_content():
                data += chunk
                if len(data) > MAX_BYTES:
                    return None
        finally:
            response.close()
        if data.startswith(b"\xff\xd8\xff"):
            target.write_bytes(data)
        else:
            raw.write_bytes(data)
            ffmpeg.convert(raw, target, "-frames:v", "1")
    except (requests.RequestsError, ffmpeg.FfmpegError, OSError):
        log.warning("could not save the thumbnail", exc_info=True)
        return None
    finally:
        raw.unlink(missing_ok=True)
    return target
