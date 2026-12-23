"""The little we need from FFmpeg, run in a helper process (see avtool.py)."""

import json
import logging
import os
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

WORKER_DIR = Path(__file__).resolve().parents[1]

log = logging.getLogger(__name__)


class FfmpegError(Exception):
    pass


@dataclass
class Probe:
    format: str
    duration: float | None
    audio_codec: str | None
    has_video: bool  # moving pictures, not cover art or a still image


def _run(timeout: float, *args: str) -> str:
    env = os.environ | {
        "PYTHONIOENCODING": "utf-8",
        "PYTHONPATH": os.pathsep.join(
            filter(None, [str(WORKER_DIR), os.environ.get("PYTHONPATH")])
        ),
    }
    try:
        done = subprocess.run(
            [sys.executable, "-m", "app.avtool", *args],
            capture_output=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            check=False,
            cwd=WORKER_DIR,
            env=env,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except subprocess.TimeoutExpired as exc:
        raise FfmpegError(f"{args[0]} timed out") from exc
    if done.returncode:
        log.warning("%s failed: %s", args[0], done.stderr.strip()[-500:])
        raise FfmpegError(f"{args[0]} exited with {done.returncode}")
    return done.stdout


def probe(path: Path) -> Probe:
    data = json.loads(_run(60, "probe", str(path)))
    name = data["format"]
    still = name.startswith(("image2", "gif")) or name.endswith("_pipe")
    return Probe(
        format=name,
        duration=data["duration"],
        audio_codec=data["audio_codec"],
        has_video=data["video"] and not still,
    )


def extract_audio(source: Path, target: Path, *, copy: bool) -> None:
    mode = "copy" if copy else "encode"
    _run(3600, "audio", str(source), str(target), mode)


def picture(
    source: Path, target: Path, *, seek: float = 0.0, max_width: int = 0
) -> None:
    _run(600, "picture", str(source), str(target), f"{seek:.2f}", str(max_width))
