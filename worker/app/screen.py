"""Read the text shown in a video, on the processor and offline.

About one frame a second is looked at. What is read is followed from frame to frame, so
that each text becomes one segment saying when it was in view.
"""

import logging
import re
from collections.abc import Callable
from contextlib import closing
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from itertools import islice, takewhile
from pathlib import Path

from . import ffmpeg
from .engine import layout, ocr
from .engine.types import Segment
from .errors import AppError, Cancelled

__all__ = ["run"]

MAX_WIDTH = 720
STEADY_READS = 4  # after this many reads with nothing new, read every other second
SIMILAR = 0.8  # how alike two readings of one text are at least
SHORT = 6  # letters; a shorter text must be nearly the same
MISSES = 2  # reads without a text before it counts as gone
RETURN = 5.0  # seconds within which a text that comes back is the same one
HOLD = 8  # looks after which a text is passed on although it is still in view
JUNK_LETTERS = 4  # seen once, and shorter than this or read with less than
JUNK_SCORE = 0.8  # this score, is noise
MARK_LETTERS = 30  # a watermark is short
MARK_SHARE = 0.4  # and in view for much of the video, unless its words give it away
MARK_WORDS = ("instagram", "tiktok", "youtube")

log = logging.getLogger(__name__)


def run(
    video: Path,
    on_segment: Callable[[Segment], None],
    on_progress: Callable[[float], None],
    cancelled: Callable[[], bool],
) -> list[Segment]:
    """What the video shows, in order of appearance; [] when it shows no text."""

    def check() -> None:
        if cancelled():
            raise Cancelled

    tracker = _Tracker(on_segment)
    reader = None
    latest, unread = b"", False  # the newest picture, and whether it has been read
    steady, wait = 0, 0
    time = duration = 0.0

    def read() -> None:
        nonlocal reader, steady, wait, unread
        if reader is None:
            reader = ocr.load()
        lines = ocr.lines(reader, latest)
        check()
        steady = 0 if tracker.look(time, layout.paragraphs(lines)) else steady + 1
        wait = 1 if steady >= STEADY_READS else 0
        unread = False

    try:
        check()
        with closing(ffmpeg.frames(video, MAX_WIDTH)) as frames:
            for time, duration, picture in frames:
                check()
                if picture:
                    latest, unread = picture, True
                if unread and not wait:
                    read()
                else:
                    wait = max(wait - 1, 0)
                    tracker.still()
                tracker.pass_on(time)
                if duration:
                    on_progress(min(time / duration, 1.0))
        if unread:
            read()
        segments = tracker.finish(duration or time + 1.0)
    except (Cancelled, AppError):
        raise
    except Exception as exc:  # whatever the decoder or the reader threw
        raise AppError(
            "internal",
            "The text in the video could not be read.",
            "Try again. If it keeps failing, restart the app.",
            500,
        ) from exc
    on_progress(1.0)
    return segments


@dataclass(eq=False)
class _Track:
    """One text, for as long as it stays in view."""

    text: str
    key: str  # its letters and digits, for comparing
    score: float
    start: float
    end: float = 0.0  # when it was first missed
    looks: int = 1
    missed: int = 0  # 0 while in view

    @property
    def gone(self) -> bool:
        return self.missed >= MISSES


@dataclass
class _Tracker:
    on_segment: Callable[[Segment], None]
    tracks: list[_Track] = field(default_factory=list)  # in order of appearance
    groups: list[list[_Track]] = field(default_factory=list)  # one for each segment
    passed: int = 0  # tracks that are in a group, or were dropped
    looks: int = 0

    def look(self, time: float, found: list[tuple[str, float]]) -> bool:
        """Take in what one frame says; True if any of it was not there before."""
        self.looks += 1
        seen: set[_Track] = set()
        changed = False
        for text, score in found:
            key = _key(text)
            if not key:
                continue
            track = self._match(key, time, seen)
            if track is None:
                if not self._part(key):
                    track = _Track(text, key, score, time)
                    self.tracks.append(track)
                    seen.add(track)
                    changed = True
                continue
            if _grows(track.key, key):
                track.text, track.key, track.score = text, key, score
                changed = True
            elif score > track.score and not _grows(key, track.key):
                track.text, track.key, track.score = text, key, score
            track.missed = 0
            track.looks += 1
            seen.add(track)
        for track in self.tracks:
            if track not in seen:
                if not track.missed:
                    track.end = time
                    changed = True
                track.missed += 1
        # A part of a text that was read as two paragraphs this time.
        for text, _ in found:
            for track in self.tracks:
                if track not in seen and track.missed == 1 and _key(text) in track.key:
                    track.missed = 0
        return changed

    def still(self) -> None:
        """The picture is as it was."""
        for track in self.tracks:
            if track.missed:
                track.missed += 1
            else:
                track.looks += 1

    def _match(self, key: str, time: float, taken: set) -> _Track | None:
        best, closest = None, 0.0
        for track in self.tracks:
            if track in taken or (track.gone and _junk(track)):
                continue
            if track.gone and time - track.end > RETURN and not self._mark(track):
                continue
            likeness = _likeness(track.key, key)
            needed = 0.9 if min(len(key), len(track.key)) < SHORT else SIMILAR
            # Words still being added, or fading out from the end.
            if not track.gone and (
                _grows(track.key, key)
                or (_grows(key, track.key) and len(key) >= 0.6 * len(track.key))
            ):
                likeness = max(likeness, needed)
            if likeness >= needed and likeness > closest:
                best, closest = track, likeness
        return best

    def _part(self, key: str) -> bool:
        """Whether it is a piece of a longer text in view, not a text of its own."""
        return len(key) >= 8 and any(
            not track.missed and len(track.key) > len(key) and key in track.key
            for track in self.tracks
        )

    def _mark(self, track: _Track) -> bool:
        """A watermark: kept once, however often it goes and comes back."""
        if len(track.key) > MARK_LETTERS or "\n" in track.text:
            return False
        if track.text.startswith("@") or any(w in track.key for w in MARK_WORDS):
            return True
        return self.looks >= 10 and track.looks >= MARK_SHARE * self.looks

    def pass_on(self, now: float, everything: bool = False) -> None:
        """Send what is settled, in order: texts that came up together as one."""
        while self.passed < len(self.tracks):
            start = self.tracks[self.passed].start
            after = islice(self.tracks, self.passed, None)
            together = list(takewhile(lambda t, start=start: t.start == start, after))
            if not everything and not all(t.gone or t.looks >= HOLD for t in together):
                return
            self.passed += len(together)
            groups: dict[object, list[_Track]] = {}
            for track in together:
                if _junk(track):
                    continue
                # Only what also leaves together belongs in one segment.
                when = track.end if track.missed else None
                groups.setdefault((when, self._mark(track)), []).append(track)
            for group in groups.values():
                self.groups.append(group)
                self.on_segment(_segment(len(self.groups) - 1, group, now))

    def finish(self, end: float) -> list[Segment]:
        for track in self.tracks:
            if not track.missed:
                track.end = end
        self.pass_on(end, everything=True)
        # Again, because texts passed on while in view may have grown or left since.
        return [
            _segment(number, group, end) for number, group in enumerate(self.groups)
        ]


def _segment(number: int, group: list[_Track], now: float) -> Segment:
    end = max(t.end if t.missed else max(t.end, now) for t in group)
    text = "\n\n".join(t.text for t in group)
    return Segment(id=number, start=group[0].start, end=end, text=text)


def _junk(track: _Track) -> bool:
    return track.looks == 1 and (
        len(track.key) < JUNK_LETTERS or track.score < JUNK_SCORE
    )


def _key(text: str) -> str:
    return "".join(c for c in text.casefold() if c.isalnum())


def _likeness(one: str, other: str) -> float:
    if one == other:
        return 1.0
    # "Step 1" and "Step 2" are nearly the same letters and not the same text. A digit on
    # one side only is more likely a letter misread.
    numbers = re.findall(r"\d+", one), re.findall(r"\d+", other)
    if all(numbers) and numbers[0] != numbers[1]:
        return 0.0
    return SequenceMatcher(None, one, other, autojunk=False).ratio()


def _grows(old: str, new: str) -> bool:
    """Whether new is old with more after it."""
    if len(old) < 2 or len(new) <= len(old):
        return False
    start = new[: len(old)]
    return SequenceMatcher(None, old, start, autojunk=False).ratio() >= 0.85
