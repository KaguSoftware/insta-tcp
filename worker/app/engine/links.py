"""Which links we accept, and where Instagram's share links lead."""

import re
from urllib.parse import urljoin, urlsplit

from curl_cffi import requests

from ..errors import AppError
from .errors_map import error

HOSTS = {"instagram.com", "www.instagram.com", "m.instagram.com"}
CANONICAL = {"p": "p", "reel": "reel", "reels": "reel", "tv": "tv"}
NOT_USERNAMES = {"stories", "explore", "accounts", "share", "p", "reel", "reels", "tv"}
CODE = re.compile(r"[A-Za-z0-9_-]+")
USERNAME = re.compile(r"[A-Za-z0-9._]+")
MAX_HOPS = 5


def _invalid() -> AppError:
    return AppError(
        "invalid_url",
        "That is not an Instagram link.",
        "Paste a link such as https://www.instagram.com/reel/…",
    )


def _unsupported() -> AppError:
    return AppError(
        "unsupported_url",
        "That Instagram page is not a post.",
        "Paste the link of a reel or a video post. Stories and profiles are not supported.",
    )


def normalise_url(raw: str) -> str:
    text = raw.strip()
    if (
        not text
        or "\\" in text
        or any(c.isspace() or not c.isprintable() for c in text)
    ):
        raise _invalid()
    if "://" not in text:
        text = "https://" + text.removeprefix("//")
    try:
        parts = urlsplit(text)
    except ValueError:
        raise _invalid() from None
    # Comparing the whole netloc also rejects userinfo, ports and lookalike hosts.
    if parts.scheme not in ("http", "https") or parts.netloc.lower() not in HOSTS:
        raise _invalid()

    path = [p for p in parts.path.split("/") if p]
    if path[:1] == ["share"]:
        kind, rest = path[1:2], path[2:]
        if (len(path) == 2 or (len(path) == 3 and kind[0] in CANONICAL)) and all(
            CODE.fullmatch(p) for p in rest or kind
        ):
            return f"https://www.instagram.com/{'/'.join(path)}"
        raise _unsupported()
    if len(path) == 3 and path[0] not in NOT_USERNAMES and USERNAME.fullmatch(path[0]):
        path = path[1:]
    if len(path) != 2 or path[0] not in CANONICAL or not CODE.fullmatch(path[1]):
        raise _unsupported()
    return f"https://www.instagram.com/{CANONICAL[path[0]]}/{path[1]}"


def is_share(url: str) -> bool:
    return urlsplit(url).path.startswith("/share/")


def resolve_share(url: str, cancelled) -> str:
    """Follow redirects one hop at a time so we never request another host."""
    for _ in range(MAX_HOPS):
        cancelled()
        try:
            response = requests.get(
                url, allow_redirects=False, impersonate="chrome", timeout=20
            )
        except requests.RequestsError:
            raise error("network") from None
        location = response.headers.get("location")
        if response.status_code == 429:
            raise error("rate_limited")
        if not 300 <= response.status_code < 400 or not location:
            raise error("private_or_removed")
        target = urlsplit(urljoin(url, location))
        if target.netloc.lower() not in HOSTS or target.scheme not in ("http", "https"):
            raise _unsupported()
        if target.path.startswith("/accounts/login"):
            raise error("rate_limited")
        url = normalise_url(target.geturl())
        if not is_share(url):
            return url
    raise _unsupported()
