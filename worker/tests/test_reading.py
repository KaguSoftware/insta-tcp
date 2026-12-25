"""Reading pictures: the layout of the text, and the real reader once."""

import logging
import socket
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
from PIL import Image, ImageDraw, ImageFont

from app import slides
from app.engine import layout
from app.engine.ocr import Line
from app.errors import AppError, Cancelled


def line(words, left, top, right=None, height=40, score=0.99):
    return Line(words, score, left, top, right or left + 20 * len(words), top + height)


def test_paragraphs_headings_and_order():
    lines = [
        line("second line of it.", 100, 345),
        line("BIG NEWS", 100, 100, height=80),
        line("TODAY", 100, 182, height=80),
        line("The first paragraph,", 100, 300),
        line("Another paragraph.", 100, 460),
    ]
    assert layout.text(lines) == (
        "BIG NEWS TODAY\n\nThe first paragraph, second line of it.\n\nAnother paragraph."
    )


def test_two_columns_between_a_headline_and_a_footer():
    lines = [
        line("A headline across both of the columns", 100, 50, right=900),
        line("left column starts", 100, 200, right=450),
        line("right column starts", 550, 200, right=900),
        line("and then ends.", 100, 245, right=420),
        line("and also ends.", 550, 245, right=880),
        line("A footer across both of the columns", 100, 500, right=900),
    ]
    assert layout.text(lines).split("\n\n") == [
        "A headline across both of the columns",
        "left column starts and then ends.",
        "right column starts and also ends.",
        "A footer across both of the columns",
    ]


def test_numbering_is_not_a_column():
    lines = [
        line("1", 100, 100, right=120),
        line("Write the code", 200, 100),
        line("2", 100, 200, right=120),
        line("Run the tests", 200, 200),
    ]
    assert layout.text(lines) == "1 Write the code\n\n2 Run the tests"


def test_list_items_stay_apart():
    lines = [line("• one thing", 100, 100), line("• another thing", 100, 145)]
    assert layout.text(lines) == "• one thing\n\n• another thing"


@pytest.mark.parametrize(
    ("first", "second", "joined"),
    [
        ("an infor-", "mation age", "an information age"),
        ("an INFOR-", "MATION age", "an INFORMATION age"),
        ("very self-", "aware", "very self-aware"),
        ("after COVID-", "19 ended", "after COVID-19 ended"),
        ("Jean-", "Paul said", "Jean-Paul said"),
        ("wait -", "what", "wait - what"),
    ],
)
def test_line_ends(first, second, joined):
    assert layout.text([line(first, 100, 100), line(second, 100, 145)]) == joined


def test_noise_is_dropped():
    lines = [
        line("maybe", 100, 100, score=0.4),
        line("U", 100, 300, score=0.7),
        line("—", 100, 500),
        line("5", 100, 700),
    ]
    assert layout.text(lines) == "5"
    assert layout.text([]) == ""


def test_turkish_capitals():
    assert layout.text([line("DEČişİK işler: iYi iPhone", 0, 0)]) == (
        "DEĞİŞİK işler: İYİ iPhone"
    )
    assert layout.text([line("iOS and Čapek", 0, 0)]) == "iOS and Čapek"


class Reader:
    def __init__(self, *results):
        self.results = list(results)

    def __call__(self, data):
        result = self.results.pop(0)
        if isinstance(result, Exception):
            raise result

        return SimpleNamespace(
            boxes=[[(0, 0), (100, 0), (100, 30), (0, 30)]],
            txts=[result] if result else None,
            scores=[0.99],
        )


def read(tmp_path, monkeypatch, reader, count, cancelled=lambda: False):
    pictures = []
    for number in range(count):
        pictures.append(tmp_path / f"slide-{number + 1}.jpg")
        pictures[-1].write_bytes(b"x")
    monkeypatch.setattr(slides.ocr, "load", lambda: reader)
    lines, progress = [], []
    found = slides.run(pictures, lines.append, progress.append, cancelled)
    assert found == lines
    return found, progress


def test_one_segment_per_picture(tmp_path, monkeypatch):
    found, progress = read(tmp_path, monkeypatch, Reader("Hello", None, "Bye"), 3)
    assert [(s.id, s.start, s.end, s.text, s.words) for s in found] == [
        (0, 0, 0, "Hello", []),
        (1, 0, 0, "", []),
        (2, 0, 0, "Bye", []),
    ]
    assert progress == [1 / 3, 2 / 3, 1.0]
    assert slides._engine is None


def test_cancel_and_failure_free_the_reader(tmp_path, monkeypatch):
    checks = iter([False, False, False, True])
    with pytest.raises(Cancelled):
        read(tmp_path, monkeypatch, Reader("a", "b"), 2, lambda: next(checks))
    with pytest.raises(AppError) as caught:
        read(tmp_path, monkeypatch, Reader(RuntimeError("boom")), 1)
    assert caught.value.code == "internal" and slides._engine is None


FONTS = (
    "C:/Windows/Fonts/arial.ttf",
    "/System/Library/Fonts/Supplemental/Arial.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
)


def test_real_reader_offline_and_silent(tmp_path, monkeypatch, capfd):
    font = next((ImageFont.truetype(f, 70) for f in FONTS if Path(f).is_file()), None)
    if font is None:
        pytest.skip("no font with Turkish letters")
    wanted = ["Şeker gibi yumuşak, ağaç gölgesi", "Işık ığdır: ığüşöç"]
    image = Image.new("RGB", (1440, 1800), "white")
    draw = ImageDraw.Draw(image)
    for number, words in enumerate(wanted):
        draw.text((100, 200 + number * 400), words, font=font, fill="black")
    image.save(tmp_path / "slide-1.jpg", quality=92)
    Image.new("RGB", (1440, 1800), "black").save(tmp_path / "slide-2.jpg")

    def offline(*args, **kwargs):
        raise AssertionError("the reader tried to go online")

    monkeypatch.setattr(socket.socket, "connect", offline)
    monkeypatch.setattr(socket, "getaddrinfo", offline)
    pictures = [tmp_path / "slide-1.jpg", tmp_path / "slide-2.jpg"]
    first, blank = slides.run(pictures, lambda _: None, lambda _: None, lambda: False)
    assert first.text == "\n\n".join(wanted)
    assert blank.text == ""
    assert capfd.readouterr() == ("", "")
    assert not logging.getLogger("RapidOCR").propagate


def test_the_reader_is_not_imported_until_needed():
    code = "import sys, app.main, app.slides; assert 'rapidocr' not in sys.modules"
    worker = Path(__file__).resolve().parents[1]
    subprocess.run([sys.executable, "-c", code], cwd=worker, check=True, timeout=60)


def test_video_text_keeps_the_lines_of_code():
    code = [line("def add(a, b):", 100, 100), line("return a + b", 100, 145)]
    [(words, score)] = layout.paragraphs(code)
    assert words == "def add(a, b):\nreturn a + b" and score == pytest.approx(0.99)
    assert layout.text(code) == "def add(a, b): return a + b"
