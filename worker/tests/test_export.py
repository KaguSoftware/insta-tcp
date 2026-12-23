import pytest

from app.engine.types import Segment, Word
from app.export import slides_txt, to_srt, to_txt


def test_txt_with_and_without_timestamps():
    segments = [Segment(0, 3.9, 5, "Merhaba."), Segment(1, 4503.2, 4505, "Güle güle.")]
    assert to_txt(segments, False) == "Merhaba.\nGüle güle.\n"
    assert to_txt(segments, True) == "[0:03] Merhaba.\n[75:03] Güle güle.\n"
    assert to_txt([], True) == ""


def test_srt_format():
    segments = [Segment(0, 0, 1.5, "One."), Segment(1, 3661.0456, 3662, "Two.")]
    assert to_srt(segments) == (
        "1\n00:00:00,000 --> 00:00:01,500\nOne.\n\n2\n01:01:01,046 --> 01:01:02,000\nTwo.\n"
    )
    assert to_srt([]) == ""


def cues(srt):
    return [block.split("\n") for block in srt.strip().split("\n\n")]


def test_long_segment_splits_on_word_timings():
    texts = [f"word{i}" for i in range(40)]
    words = [Word(i * 0.5, i * 0.5 + 0.4, t) for i, t in enumerate(texts)]
    result = cues(to_srt([Segment(0, 0, 20, " ".join(texts), words)]))
    assert len(result) >= 3
    assert " ".join(" ".join(c[2:]) for c in result) == " ".join(texts)
    assert all(len(c[2:]) <= 2 and max(map(len, c[2:])) <= 50 for c in result)
    assert result[1][1].startswith("00:00:0")
    first_of_second = int(result[1][2].split()[0].removeprefix("word"))
    assert (
        result[1][1].split(" -->")[0]
        == f"00:00:{first_of_second // 2:02d},{first_of_second % 2 * 500:03d}"
    )


def test_long_segment_without_words_is_split_evenly():
    text = "a sentence that keeps going " * 8
    result = cues(to_srt([Segment(0, 10, 30, text.strip())]))
    assert len(result) >= 3
    assert result[0][1].startswith("00:00:10,000")
    assert result[-1][1].endswith("00:00:30,000")
    assert " ".join(" ".join(c[2:]) for c in result) == text.strip()


def test_text_without_spaces_stays_that_way():
    words = [Word(i, i + 0.9, "字" * 10) for i in range(12)]
    result = cues(to_srt([Segment(0, 0, 12, "字" * 120, words)]))
    assert "".join("".join(c[2:]) for c in result) == "字" * 120
    assert " " not in "".join("".join(c[2:]) for c in result)


@pytest.mark.parametrize("words", [[], [Word(0.0, 30.0, "Hi.")]])
def test_a_short_cue_does_not_linger(words):
    srt = to_srt([Segment(0, 0.0, 30.0, "Hi.", words)])
    assert "00:00:00,000 --> 00:00:07,000" in srt


def test_slides_txt():
    slides = [
        Segment(0, 0, 0, "One\n\nTwo"),
        Segment(1, 0, 0, ""),
        Segment(2, 0, 0, "Üç"),
    ]
    assert slides_txt(slides) == "Slide 1\nOne\n\nTwo\n\nSlide 2\n\nSlide 3\nÜç\n"
