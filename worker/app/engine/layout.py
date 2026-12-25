"""Turn the lines found in a picture into text that reads like it was written."""

import re
from statistics import median

from .ocr import Line

MIN_SCORE = 0.6
MIN_LONE_SCORE = 0.85  # a single character is usually a stray mark
PARAGRAPH_GAP = 0.6  # blank space between two lines, in line heights
SIZE_CHANGE = 1.35  # a heading is at least this much taller than the text under it
GUTTER = 0.6  # the narrowest space between two columns, in line heights
COLUMN_LINES = 2
COLUMN_LETTERS = 8  # on average; narrower than this is numbering, not a column
# A line that only a program would end or begin like this.
CODE_LINE = re.compile(
    r"[{};]$|\)\s*:$|=>|==|^(def|class|import|from \S+ import|const|let|var|function|"
    r"return|if \(|for \(|npm|pip|git)\b|^[\w.]+ ?= ?\S|^[\w.]+\(.*\)$"
)
LIST_ITEM = re.compile(r"(?:[•●▪◦‣✓✔→]|[-–*]\s|\d{1,2}[.)]\s)")
# Words that keep their hyphen when it falls at the end of a line.
COMPOUNDS = frozenset(
    {"all", "anti", "co", "cross", "e", "ex", "full", "half", "high", "long", "low",
     "multi", "non", "part", "post", "pre", "real", "self", "short", "so", "third",
     "twenty", "well"}
)  # fmt: skip
CJK = re.compile(r"[\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uff60]")


def text(lines: list[Line]) -> str:
    """Paragraphs separated by a blank line, or "" when there is nothing to read."""
    return _turkish("\n\n".join(words for words, _ in _blocks(lines, False)))


def paragraphs(lines: list[Line]) -> list[tuple[str, float]]:
    """Each paragraph with the reader's score for it; code keeps its line breaks."""
    return [(_turkish(words), score) for words, score in _blocks(lines, True)]


def _blocks(lines: list[Line], code: bool) -> list[tuple[str, float]]:
    kept = [line for line in lines if _worth_keeping(line)]
    if not kept:
        return []
    found = []
    for column in _columns(kept):
        found += _paragraphs(_rows(column), code)
    return found


def _worth_keeping(line: Line) -> bool:
    letters = sum(c.isalnum() for c in line.text)
    if not letters or line.score < MIN_SCORE:
        return False
    return len(line.text.strip()) > 1 or line.score >= MIN_LONE_SCORE


def _height(line: Line) -> float:
    return line.bottom - line.top


def _columns(lines: list[Line]) -> list[list[Line]]:
    """Split into blocks to be read one after another.

    Lines that reach across the gutter (a headline, a footer) stay where they are;
    what lies between them is read left column first.
    """
    gap = median(map(_height, lines)) * GUTTER
    downwards = sorted(lines, key=lambda line: line.top)
    # Try a gutter just right of every line, and keep the one that splits the most.
    split, blocks = max(
        (
            _split(downwards, edge + gap / 2, gap / 2)
            for edge in sorted({line.right for line in lines})
        ),
        key=lambda found: found[0],
    )
    if not split:
        return [lines]
    # Put neighbouring full-width lines back together so their paragraph survives.
    merged: list[list[Line]] = []
    previous_single = False
    for block in blocks:
        single = len(block) == 1
        if single and previous_single:
            merged[-1] += block
        else:
            merged.append(list(block))
        previous_single = single
    return merged


def _split(lines: list[Line], cut: float, half: float) -> tuple[int, list[list[Line]]]:
    """Blocks for a gutter at cut, and how many lines ended up in columns."""
    blocks: list[list[Line]] = []
    band: list[Line] = []
    split = 0
    for line in [*lines, None]:
        if line and (line.right <= cut - half or line.left >= cut + half):
            band.append(line)
            continue
        # A line across the gutter, or the end: what came before it is complete.
        left = [other for other in band if other.right <= cut]
        right = [other for other in band if other.left >= cut]
        if _side_by_side(left, right):
            split += len(band)
            blocks += [left, right]
        elif band:
            blocks.append(band)
        band = []
        if line:
            blocks.append([line])
    return split, blocks


def _side_by_side(left: list[Line], right: list[Line]) -> bool:
    for side in (left, right):
        if len(side) < COLUMN_LINES:
            return False
        if sum(len(line.text) for line in side) / len(side) < COLUMN_LETTERS:
            return False
    spans = [
        (min(line.top for line in side), max(line.bottom for line in side))
        for side in (left, right)
    ]
    shared = min(spans[0][1], spans[1][1]) - max(spans[0][0], spans[1][0])
    return shared > 0.5 * min(bottom - top for top, bottom in spans)


def _rows(lines: list[Line]) -> list[Line]:
    """Join pieces that sit on the same line, left to right."""
    rows: list[list[Line]] = []
    for line in sorted(lines, key=lambda line: line.top + line.bottom):
        if rows:
            last = rows[-1][-1]
            apart = abs((line.top + line.bottom) - (last.top + last.bottom)) / 2
            if apart < 0.5 * min(_height(line), _height(last)):
                rows[-1].append(line)
                continue
        rows.append([line])
    joined = []
    for row in rows:
        row.sort(key=lambda line: line.left)
        joined.append(
            Line(
                " ".join(piece.text.strip() for piece in row),
                min(piece.score for piece in row),
                row[0].left,
                median(piece.top for piece in row),
                max(piece.right for piece in row),
                median(piece.bottom for piece in row),
            )
        )
    return joined


def _paragraphs(rows: list[Line], code: bool) -> list[tuple[str, float]]:
    paragraphs: list[list[Line]] = []
    heights: list[float] = []  # of the lines in the current paragraph
    previous = None
    for row in rows:
        words = row.text.strip()
        new = previous is None or bool(LIST_ITEM.match(words))
        if not new:
            usual = median(heights)
            small, large = sorted((usual, _height(row)))
            gap = row.top - previous.bottom
            new = gap > PARAGRAPH_GAP * small or large > SIZE_CHANGE * small
        if new:
            paragraphs.append([row])
            heights = []
        else:
            paragraphs[-1].append(row)
        heights.append(_height(row))
        previous = row
    return [_block(found, code) for found in paragraphs]


def _block(rows: list[Line], code: bool) -> tuple[str, float]:
    words = [row.text.strip() for row in rows]
    score = sum(row.score * len(row.text) for row in rows)
    score /= sum(len(row.text) for row in rows)
    if code and sum(bool(CODE_LINE.search(line)) for line in words) >= 2:
        return "\n".join(words), score
    joined = words[0]
    for line in words[1:]:
        joined = _join(joined, line)
    return joined, score


def _join(before: str, after: str) -> str:
    """Put two lines of one paragraph together."""
    if before.endswith("\u00ad"):
        return before[:-1] + after
    if len(before) > 1 and before.endswith("-") and before[-2].isalnum():
        fragment = re.split(r"[^\w-]+", before[:-1])[-1]
        first = after.split(" ", 1)[0]
        # "infor-/mation" loses its hyphen; "self-/aware" and "COVID-/19" keep it.
        broken = (
            fragment.isalpha()
            and fragment.lower() not in COMPOUNDS
            and first[:1].isalpha()
            and (first[:1].islower() or (fragment.isupper() and first.isupper()))
        )
        return (before[:-1] if broken else before) + after
    if CJK.match(before[-1:]) and CJK.match(after[:1]):
        return before + after
    return f"{before} {after}"


def _turkish(words: str) -> str:
    """Undo the reader's habitual mistakes with Turkish capitals.

    It reads Ğ as Č, and inside a capitalised word it takes İ and Ş for small letters.
    """
    if not re.search("[ığşİĞŞ]", words):
        return words

    def capital(match: re.Match) -> str:
        word = match[0]
        others = [c for c in word if c not in "iş"]
        if (
            len(word) > 2
            and others
            and all(c.isupper() for c in others)
            and word != "iOS"
        ):
            return word.replace("i", "İ").replace("ş", "Ş")
        return word

    return re.sub(r"[^\W\d_]+", capital, words.replace("Č", "Ğ"))
