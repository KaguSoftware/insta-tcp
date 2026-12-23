"""Speech models: downloaded once into models/<name>/, then used offline.

A download happens in models/<name>.partial/ and the folder is renamed only when
every file has been verified, so an interrupted download never looks ready.
"""

import hashlib
import json
import logging
import shutil
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from pathlib import Path
from typing import Literal

from . import paths
from .errors import AppError

ModelState = Literal["missing", "downloading", "ready"]

REPOS = {
    "transcribe": "dropbox-dash/faster-whisper-large-v3-turbo",
    "translate": "Systran/faster-whisper-medium",
}
# large-v3 needs preprocessor_config.json for its 128 mel bins.
REQUIRED = {
    "transcribe": (
        "config.json",
        "model.bin",
        "tokenizer.json",
        "preprocessor_config.json",
    ),
    "translate": ("config.json", "model.bin", "tokenizer.json"),
}
WANTED = ("config.json", "preprocessor_config.json", "model.bin", "tokenizer.json")
MARKER = ".complete"
HUB = "https://huggingface.co"
CHUNK = 1 << 20

log = logging.getLogger(__name__)
_locks = {name: threading.Lock() for name in REPOS}
_active: set[str] = set()


def _folder(name: str) -> Path:
    return paths.MODELS / name


def _complete(name: str) -> bool:
    folder = _folder(name)
    if (folder / MARKER).is_file():
        return True
    # A folder placed by hand or by huggingface_hub has no marker.
    return all((folder / f).is_file() for f in REQUIRED[name]) and any(
        folder.glob("vocabulary.*")
    )


def state(name: str) -> ModelState:
    if _complete(name):
        return "ready"
    return "downloading" if name in _active else "missing"


def ensure(name: str, on_progress: Callable[[float], None]) -> Path:
    """Return the model folder, downloading it first if needed.

    Exceptions raised by on_progress (such as Cancelled) stop the download; the
    bytes already fetched are kept for next time.
    """
    with _locks[name]:
        if _complete(name):
            return _folder(name)
        _active.add(name)
        try:
            _download(name, on_progress)
        except (OSError, ValueError, KeyError) as exc:
            log.exception("download of model %s failed", name)
            raise AppError(
                "model_download_failed",
                "The speech model could not be downloaded.",
                "Check your connection and free disk space, then retry. "
                "The download continues where it stopped.",
                503,
            ) from exc
        finally:
            _active.discard(name)
        return _folder(name)


def _open(url: str, offset: int = 0):
    headers = {"User-Agent": "insa-url"}
    if offset:
        headers["Range"] = f"bytes={offset}-"
    return urllib.request.urlopen(
        urllib.request.Request(url, headers=headers), timeout=30
    )


def _manifest(repo: str) -> list[dict]:
    with _open(f"{HUB}/api/models/{repo}/tree/main") as response:
        entries = json.load(response)
    files = [
        {"name": e["path"], "size": e["size"], "sha256": e.get("lfs", {}).get("oid")}
        for e in entries
        if e["type"] == "file"
        and (e["path"] in WANTED or e["path"].startswith("vocabulary."))
    ]
    if not any(f["name"] == "model.bin" for f in files):
        raise ValueError(f"{repo} has no model.bin")
    return files


def _download(name: str, on_progress: Callable[[float], None]) -> None:
    repo = REPOS[name]
    files = _manifest(repo)
    total = sum(f["size"] for f in files)
    staging = paths.MODELS / f"{name}.partial"
    staging.mkdir(parents=True, exist_ok=True)

    done = 0
    reported = 0.0

    def advance(amount: int) -> None:
        nonlocal done, reported
        done += amount
        now = time.monotonic()
        if now - reported >= 0.2 or done >= total:
            reported = now
            on_progress(min(done / total, 1.0))

    for file in files:
        target = staging / file["name"]
        if target.is_file() and target.stat().st_size == file["size"]:
            advance(file["size"])
        else:
            _fetch_file(
                f"{HUB}/{repo}/resolve/main/{file['name']}", target, file, advance
            )

    (staging / MARKER).write_text(
        json.dumps({"repo": repo, "files": files}), encoding="utf-8"
    )
    final = _folder(name)
    if final.exists():
        aside = paths.MODELS / f"{name}.broken"
        shutil.rmtree(aside, ignore_errors=True)
        final.rename(aside)
    staging.rename(final)


def _fetch_file(
    url: str, target: Path, file: dict, advance: Callable[[int], None]
) -> None:
    part = target.with_name(target.name + ".part")
    size = file["size"]
    have = part.stat().st_size if part.is_file() else 0
    if have > size:
        part.unlink()
        have = 0
    advance(have)

    failures = 0
    while have < size:
        try:
            with _open(url, have) as response:
                if have and response.status != 206:
                    advance(-have)
                    have = 0
                with part.open("ab" if have else "wb") as out:
                    while chunk := response.read(CHUNK):
                        out.write(chunk)
                        have += len(chunk)
                        advance(len(chunk))
            if have < size:
                raise ConnectionError("connection closed early")
        except (urllib.error.URLError, ConnectionError, TimeoutError) as exc:
            failures += 1
            if failures > 3:
                raise
            log.warning("retrying %s after %s", target.name, exc)
            time.sleep(failures)
            have = part.stat().st_size if part.is_file() else 0

    if have != size or (file["sha256"] and _sha256(part) != file["sha256"]):
        part.unlink()
        raise ValueError(f"{target.name} is corrupt")
    part.replace(target)


def _sha256(path: Path) -> str:
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()
