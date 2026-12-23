"""yt-dlp speaks in raw text; users get the contract's codes and plain sentences."""

import errno
import re
import socket
import ssl
import urllib.error

from curl_cffi import requests

from .. import ffmpeg
from ..errors import AppError

NETWORK_ERRORS = (
    ConnectionError,
    TimeoutError,
    socket.gaierror,
    socket.herror,
    ssl.SSLError,
    urllib.error.URLError,
    requests.RequestsError,
)
NETWORK_ERRNOS = {
    errno.ENETDOWN,
    errno.ENETUNREACH,
    errno.ENETRESET,
    errno.EHOSTUNREACH,
}

MESSAGES = {
    "internal": (
        "The video could not be saved or converted on this computer.",
        "Check that there is free disk space, then retry.",
        500,
    ),
    "private_or_removed": (
        "Instagram would not show this post.",
        (
            "It may be private or deleted, or hidden from visitors who are not logged "
            "in. If you can watch it yourself, save the video file and drop it in here "
            "instead."
        ),
        404,
    ),
    "rate_limited": (
        "Instagram is asking for a login or slowing requests down.",
        "Wait a few minutes before retrying, or drop a downloaded video file in instead.",
        429,
    ),
    "image_only": (
        "This post has no video or picture that can be used.",
        "Paste the link of a reel, or of a post with pictures or videos.",
        422,
    ),
    "no_audio": (
        "This video has no sound.",
        "There is nothing to transcribe. Try a different post.",
        422,
    ),
    "network": (
        "Instagram could not be reached.",
        "Check your internet connection, then retry.",
        502,
    ),
    "extractor_outdated": (
        "The post could not be read.",
        (
            "Instagram may have changed. Updating yt-dlp often helps; "
            "you can also drop a downloaded video file in instead."
        ),
        502,
    ),
}

# Checked in order: the login-page message also mentions logging in.
PATTERNS = (
    # yt-dlp reports a failed write as its own download error.
    (
        "internal",
        (
            r"no space left|not enough space|disk full|unable to write|"
            r"unable to open for writing|unable to rename|permission denied|"
            r"\[Errno (13|28)\]|\[WinError (5|32|112)\]"
        ),
    ),
    (
        "rate_limited",
        r"redirected to the login page|rate.?limit|\b429\b|HTTP Error 401",
    ),
    ("image_only", r"there is no video in this post|no video formats found"),
    (
        "private_or_removed",
        (
            r"empty media response|only available for registered users|"
            r"restricted video|page isn.t available|HTTP Error 404|private"
        ),
    ),
    (
        "network",
        (
            r"timed? ?out|getaddrinfo|resolve host|failed to resolve|unable to connect|"
            r"connection (refused|reset|aborted)|network is unreachable|"
            r"curl: \((6|7|28|35|56)\)|HTTP Error 5\d\d"
        ),
    ),
)


def error(code: str) -> AppError:
    message, hint, status = MESSAGES[code]
    return AppError(code, message, hint, status)


def from_text(text: str) -> AppError:
    for code, pattern in PATTERNS:
        if re.search(pattern, text, re.IGNORECASE):
            return error(code)
    return error("extractor_outdated")


def from_exception(exc: Exception) -> AppError:
    if isinstance(exc, ffmpeg.FfmpegError):
        return error("internal")
    if isinstance(exc, OSError):
        network = (
            isinstance(exc, NETWORK_ERRORS)
            or exc.errno in NETWORK_ERRNOS
            or 10000 <= (getattr(exc, "winerror", None) or 0) < 12000  # Winsock
        )
        return error("network" if network else "internal")
    return from_text(str(exc))
