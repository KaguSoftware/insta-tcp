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
        "{site} would not show this {thing}.",
        (
            "It may be private or deleted, limited by age or country, or hidden from "
            "visitors who are not logged in. If you can watch it yourself, save the "
            "video file and drop it in here instead."
        ),
        404,
    ),
    "rate_limited": (
        "{site} is asking for a login or slowing requests down.",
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
        "{site} could not be reached.",
        "Check your internet connection, then retry.",
        502,
    ),
    "extractor_outdated": (
        "The {thing} could not be read.",
        (
            "{site} may have changed. Updating yt-dlp often helps; "
            "you can also drop a downloaded video file in instead."
        ),
        502,
    ),
    "live": (
        "Live streams and premieres cannot be transcribed.",
        "Paste the link again once it has ended and the video is up.",
        400,
    ),
    "too_long": (
        "This video is longer than 4 hours.",
        "Save the part you need as a file and drop that in instead.",
        422,
    ),
}
# Where what is said differs from the code it goes by.
CODES = {"live": "unsupported_url"}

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
    # YouTube says "unavailable" for this too, so it is asked about first.
    ("rate_limited", r"try again later|not a bot|captcha"),
    (
        "live",
        r"live event|premieres in|premiere will begin|live stream|not currently live",
    ),
    (
        "private_or_removed",
        (
            r"confirm your age|age.restricted|inappropriate for some users|"
            r"members.only|join this channel|private video|video (is )?unavailable|"
            r"has been removed|not available in your country|from your location|"
            r"geo.?restrict|not made this video available|account.{0,40}terminated|"
            r"requires payment|premium members"
        ),
    ),
    (
        "rate_limited",
        r"redirected to the login page|rate.?limit|\b429\b|HTTP Error 401|sign in",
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


def error(code: str, site: str = "Instagram") -> AppError:
    message, hint, status = MESSAGES[code]
    words = {"site": site, "thing": "video" if site == "YouTube" else "post"}
    return AppError(
        CODES.get(code, code), message.format(**words), hint.format(**words), status
    )


def from_text(text: str, site: str = "Instagram") -> AppError:
    for code, pattern in PATTERNS:
        if re.search(pattern, text, re.IGNORECASE):
            return error(code, site)
    return error("extractor_outdated", site)


def from_exception(exc: Exception, site: str = "Instagram") -> AppError:
    if isinstance(exc, ffmpeg.FfmpegError):
        return error("internal")
    if isinstance(exc, OSError):
        network = (
            isinstance(exc, NETWORK_ERRORS)
            or exc.errno in NETWORK_ERRNOS
            or 10000 <= (getattr(exc, "winerror", None) or 0) < 12000  # Winsock
        )
        return error("network" if network else "internal", site)
    return from_text(str(exc), site)
