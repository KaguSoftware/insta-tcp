"""English translation, using Whisper's translate task and its own model."""

from collections.abc import Callable
from pathlib import Path

from . import transcribe


def run(
    audio: Path,
    language: str | None,
    on_segment: Callable[[transcribe.Segment], None],
    on_progress: Callable[[float], None],
    on_info: Callable[[str, str], None],
    cancelled: Callable[[], bool],
) -> list[transcribe.Segment]:
    return transcribe.run(
        audio, "translate", language, on_segment, on_progress, on_info, cancelled
    )
