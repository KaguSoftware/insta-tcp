"""Speech to text, on the GPU when possible and on the CPU otherwise."""

import logging
import sys
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Literal

from . import models
from .engine.types import Segment, Word
from .engine.worker import ChildFailed, ModelProcess
from .errors import AppError, Cancelled

__all__ = ["Segment", "Word", "preload", "release", "run"]

# No free-VRAM check: int8 on the GPU works with far less than it appears to need.
DEVICES = (("cuda", "int8_float16"), ("cpu", "int8"))
if sys.platform == "darwin":  # there is no CUDA on a Mac to try first
    DEVICES = DEVICES[1:]

log = logging.getLogger(__name__)
_process = ModelProcess()
_busy = threading.Lock()


def run(
    audio: Path,
    task: Literal["transcribe", "translate"],
    language: str | None,
    on_segment: Callable[[Segment], None],
    on_progress: Callable[[float], None],
    on_info: Callable[[str, str], None],
    cancelled: Callable[[], bool],
) -> list[Segment]:
    """Return the segments of audio; [] means no speech.

    If the GPU fails part way, the run starts over on the CPU: on_info is called
    again and segment ids restart at 0, replacing the earlier ones.
    """

    def check_cancelled(_: float = 0.0) -> None:
        if cancelled():
            raise Cancelled

    check_cancelled()
    name = "translate" if task == "translate" else "transcribe"
    model = models.ensure(name, check_cancelled)
    request = {
        "model": str(model),
        "audio": str(Path(audio).resolve()),
        "task": task,
        "language": language,
    }

    while not _busy.acquire(timeout=0.1):
        check_cancelled()
    try:
        for device, compute in DEVICES:
            check_cancelled()  # a cancel can look like a crash: do not retry it
            try:
                return _attempt(
                    request | {"device": device, "compute": compute},
                    on_segment,
                    on_progress,
                    on_info,
                    cancelled,
                )
            except ChildFailed as exc:
                log.warning("transcription on %s failed: %s", device, exc)
    finally:
        _busy.release()
    raise AppError(
        "transcription_failed",
        "The audio could not be transcribed.",
        "Retry. If it keeps failing, restart the app and close other programs using the GPU.",
        500,
    )


def preload(cancelled: Callable[[], bool]) -> None:
    """Load the speech model ahead of its first request, if the model process is free.

    The process is released after the same idle time as after a run.
    """
    if models.state("transcribe") != "ready" or not _busy.acquire(blocking=False):
        return
    try:
        device, compute = DEVICES[0]
        model = models.ensure("transcribe", lambda _: None)
        request = {
            "model": str(model),
            "device": device,
            "compute": compute,
            "load": True,
        }
        for _ in _process.request(request, cancelled):
            pass
    except Cancelled:
        pass
    except ChildFailed as exc:
        log.warning("could not load the model early on %s: %s", device, exc)
    finally:
        _busy.release()


def release() -> None:
    """Kill the warm model process now, freeing its memory."""
    _process.kill()


def _attempt(request, on_segment, on_progress, on_info, cancelled) -> list[Segment]:
    segments: list[Segment] = []
    duration = 0.0
    messages = _process.request(request, cancelled)
    try:
        for message in messages:
            if message["type"] == "info":
                duration = message["duration"]
                on_info(message["language"], request["device"])
            elif message["text"]:
                segment = Segment(
                    id=len(segments),
                    start=message["start"],
                    end=message["end"],
                    text=message["text"],
                    words=[Word(**word) for word in message["words"]],
                )
                segments.append(segment)
                on_segment(segment)
                if duration > 0:
                    on_progress(min(segment.end / duration, 1.0))
    finally:
        messages.close()  # a callback that raised must not leave the child mid-request
    on_progress(1.0)
    return segments
