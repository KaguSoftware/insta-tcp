"""The little we need from FFmpeg, run in a helper process (see avtool.py)."""

import json
import logging
import os
import struct
import subprocess
import sys
import tempfile
import threading
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

WORKER_DIR = Path(__file__).resolve().parents[1]

log = logging.getLogger(__name__)

FRAME = struct.Struct("<ddI")  # time, duration of the video, length of the JPEG
FRAME_TIMEOUT = 120.0  # seconds without a frame


class FfmpegError(Exception):
    pass


@dataclass
class Probe:
    format: str
    duration: float | None
    audio_codec: str | None
    has_video: bool  # moving pictures, not cover art or a still image


def _helper() -> dict:
    """How to start app.avtool."""
    env = os.environ | {
        "PYTHONIOENCODING": "utf-8",
        "PYTHONPATH": os.pathsep.join(
            filter(None, [str(WORKER_DIR), os.environ.get("PYTHONPATH")])
        ),
    }
    return {
        "cwd": WORKER_DIR,
        "env": env,
        "creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0),
    }


def _run(timeout: float, *args: str) -> str:
    try:
        done = subprocess.run(
            [sys.executable, "-m", "app.avtool", *args],
            capture_output=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            check=False,
            **_helper(),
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


def frames(source: Path, max_width: int) -> Iterator[tuple[float, float, bytes]]:
    """(time, duration, JPEG) about once a second, read one at a time from the helper.

    The JPEG is b"" while the picture stays as it was. Nothing goes to disk, and the
    helper waits until each one is taken. Closing the iterator stops it.
    """
    with tempfile.TemporaryFile() as errors:
        process = subprocess.Popen(
            [sys.executable, "-m", "app.avtool", "frames", str(source), str(max_width)],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=errors,
            **_helper(),
        )
        try:
            while True:
                # A decoder stuck on a damaged file must not hold the queue for good.
                watch = threading.Timer(FRAME_TIMEOUT, process.kill)
                watch.start()
                try:
                    head = process.stdout.read(FRAME.size)
                    if len(head) < FRAME.size:
                        break
                    time, duration, size = FRAME.unpack(head)
                    picture = process.stdout.read(size)
                finally:
                    watch.cancel()
                if len(picture) < size:
                    break
                yield time, duration, picture
            if process.wait(30):
                errors.seek(0)
                detail = errors.read().decode(errors="replace").strip()[-500:]
                log.warning("frames failed: %s", detail)
                raise FfmpegError(f"frames exited with {process.returncode}")
        finally:
            # Left to notice by itself that nobody is listening: on Windows a killed
            # interpreter can hold on to the video a moment longer than we wait.
            process.stdout.close()
            try:
                process.wait(10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
