"""Read the text off pictures, on the processor and offline."""

from collections.abc import Callable
from pathlib import Path

from .engine import layout, ocr
from .engine.types import Segment
from .errors import AppError, Cancelled

__all__ = ["release", "run"]

_engine = None


def _load():
    global _engine
    if _engine is None:
        _engine = ocr.load()
    return _engine


def release() -> None:
    """Free the model's memory."""
    global _engine
    _engine = None


def run(
    pictures: list[Path],
    on_segment: Callable[[Segment], None],
    on_progress: Callable[[float], None],
    cancelled: Callable[[], bool],
) -> list[Segment]:
    """One segment per picture, in order; its text is "" for a picture without any."""

    def check() -> None:
        if cancelled():
            raise Cancelled

    segments: list[Segment] = []
    try:
        check()
        read = _load()
        for number, picture in enumerate(pictures):
            check()
            lines = ocr.lines(read, picture)
            check()
            text = layout.text(lines)
            segments.append(Segment(id=number, start=0.0, end=0.0, text=text))
            on_segment(segments[-1])
            on_progress((number + 1) / len(pictures))
    except (Cancelled, AppError):
        raise
    except Exception as exc:  # whatever the reader threw
        raise AppError(
            "internal",
            "The text could not be read from the pictures.",
            "Retry. If it keeps failing, restart the app.",
            500,
        ) from exc
    finally:
        release()
    return segments
