"""Plain text and SubRip downloads."""

import re

from .engine.types import Segment

MAX_CUE_CHARS = 84  # two lines of 42
MAX_CUE_SECONDS = 7.0
LINE_CHARS = 42
SENTENCE_END = re.compile(r"[.!?…。！？]$")


def to_txt(segments: list[Segment], timestamps: bool) -> str:
    lines = []
    for segment in segments:
        text = segment.text.strip()
        if timestamps:
            minutes, seconds = divmod(int(segment.start), 60)
            text = f"[{minutes}:{seconds:02d}] {text}"
        lines.append(text)
    return "".join(f"{line}\n" for line in lines)


def slides_txt(segments: list[Segment]) -> str:
    """Each slide under a line "Slide n", with a blank line between slides."""
    return "\n".join(
        f"Slide {segment.id + 1}\n"
        + (f"{text}\n" if (text := segment.text.strip()) else "")
        for segment in segments
    )


def to_srt(segments: list[Segment]) -> str:
    cues = [
        (start, min(end, start + MAX_CUE_SECONDS), text)
        for segment in segments
        for start, end, text in _cues(segment)
        if text
    ]
    return "\n".join(
        f"{number}\n{_clock(start)} --> {_clock(max(end, start + 0.001))}\n{_wrap(text)}\n"
        for number, (start, end, text) in enumerate(cues, start=1)
    )


def _clock(seconds: float) -> str:
    total = max(round(seconds * 1000), 0)
    total, millis = divmod(total, 1000)
    total, secs = divmod(total, 60)
    hours, minutes = divmod(total, 60)
    return f"{hours:02d}:{minutes:02d}:{secs:02d},{millis:03d}"


def _cues(segment: Segment) -> list[tuple[float, float, str]]:
    text = " ".join(segment.text.split())
    fits = len(text) <= MAX_CUE_CHARS and segment.end - segment.start <= MAX_CUE_SECONDS
    if fits:
        return [(segment.start, segment.end, text)]
    return (
        _split_on_words(segment, text)
        if segment.words
        else _split_evenly(segment, text)
    )


def _split_on_words(segment: Segment, text: str) -> list[tuple[float, float, str]]:
    # Slice the segment text rather than joining words, so languages written
    # without spaces stay that way.
    spans = []
    cursor = 0
    for word in segment.words:
        found = text.find(word.text, cursor)
        if found < 0:
            return _split_evenly(segment, text)
        cursor = found + len(word.text)
        spans.append((found, cursor, word))

    cues = []
    group: list = []

    def flush() -> None:
        if group:
            first = 0 if not cues else group[0][0]
            cues.append(
                (
                    group[0][2].start,
                    group[-1][2].end,
                    text[first : group[-1][1]].strip(),
                )
            )
            group.clear()

    for span in spans:
        if group and (
            span[1] - group[0][0] > MAX_CUE_CHARS
            or span[2].end - group[0][2].start > MAX_CUE_SECONDS
        ):
            flush()
        group.append(span)
        # A sentence end is the nicest break, once the cue is worth showing.
        if SENTENCE_END.search(span[2].text) and span[1] - group[0][0] >= LINE_CHARS:
            flush()
    flush()
    return cues


def _split_evenly(segment: Segment, text: str) -> list[tuple[float, float, str]]:
    """Without word timings, give each piece time in proportion to its length."""
    duration = segment.end - segment.start
    limit = MAX_CUE_CHARS
    if duration > MAX_CUE_SECONDS:
        limit = min(limit, max(int(len(text) * MAX_CUE_SECONDS / duration), LINE_CHARS))
    pieces = _chunks(text, limit)
    total = sum(len(p) for p in pieces) or 1
    cues, start = [], segment.start
    for piece in pieces:
        end = start + duration * len(piece) / total
        cues.append((start, end, piece))
        start = end
    return cues


def _chunks(text: str, limit: int) -> list[str]:
    chunks: list[str] = []
    for word in text.split():
        if chunks and len(chunks[-1]) + 1 + len(word) <= limit:
            chunks[-1] += f" {word}"
        else:
            chunks.extend(word[i : i + limit] for i in range(0, len(word), limit))
    return chunks


def _wrap(text: str) -> str:
    """Break a long cue into two lines of similar length."""
    spaces = [i for i, c in enumerate(text) if c == " "]
    if len(text) <= LINE_CHARS or not spaces:
        return text
    cut = min(spaces, key=lambda i: abs(i - len(text) / 2))
    return f"{text[:cut]}\n{text[cut + 1 :]}"
