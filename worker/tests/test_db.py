import pytest

from app.db import Database
from app.schemas import Segment


@pytest.fixture
def db(tmp_path):
    database = Database(tmp_path / "t.db")
    database.open()
    database.insert(
        id="a" * 32, kind="file", status="done", title="Kırmızı café", author="İlker",
        caption="Şeker gibi",
    )  # fmt: skip
    database.replace_segments(
        "a" * 32, "original", [Segment(id=0, start=0, end=1, text="Ağaçlar")]
    )
    yield database
    database.close()


@pytest.mark.parametrize(
    "q",
    ["kirmizi", "kırmızı", "KIRMIZI", "cafe", "caf", "ilker", "İLKER", "seker", "agac",
     "kirm seker", '"cafe'],
)  # fmt: skip
def test_search_finds_without_accents_and_by_prefix(db, q):
    assert db.list_jobs(q, 50, 0)[1] == 1


@pytest.mark.parametrize(
    "q",
    ['"foo* AND', "AND", "OR NOT", "NEAR(a b)", "title:x", "(", '"', '""', "*", "-", "a^b",
     "'; DROP TABLE jobs;--", "\x00", "💥", "kirmizi yok"],
)  # fmt: skip
def test_hostile_queries_never_raise(db, q):
    assert db.list_jobs(q, 50, 0)[1] == 0


def test_replacing_segments_leaves_no_duplicates(db):
    db.replace_segments(
        "a" * 32, "original", [Segment(id=0, start=0, end=1, text="Deniz")]
    )
    assert [s.text for s in db.segments("a" * 32, "original")] == ["Deniz"]
    assert db.list_jobs("agac", 50, 0)[1] == 0


def test_pragmas(db):
    assert db.conn.execute("PRAGMA journal_mode").fetchone()[0] == "wal"
    assert db.conn.execute("PRAGMA foreign_keys").fetchone()[0] == 1


# "mi-ravam ketab" written with a ZWNJ, Arabic yeh and kaf, harakat and a tatweel.
PERSIAN = "\u0645\u064a\u200c\u0631\u0648\u0645 \u0643\u0650\u062a\u0640\u0627\u0628"


@pytest.mark.parametrize(
    "q",
    [
        "\u0645\u06cc\u200c\u0631\u0648\u0645",  # with ZWNJ
        "\u0645\u06cc\u0631\u0648\u0645",  # joined
        "\u0645\u06cc \u0631\u0648\u0645",  # spaced
        "\u0645\u064a\u0631\u0648\u0645 \u06a9\u062a\u0627\u0628",
        "\u0643\u062a\u0627\u0628",
    ],
)
def test_persian_search(db, q):
    db.replace_segments(
        "a" * 32, "original", [Segment(id=0, start=0, end=1, text=PERSIAN)]
    )
    assert db.list_jobs(q, 50, 0)[1] == 1


def test_zwnj_query_finds_joined_text(db):
    db.update("a" * 32, title="\u0645\u06cc\u0631\u0648\u0645")
    assert db.list_jobs("\u0645\u06cc\u200c\u0631\u0648\u0645", 50, 0)[1] == 1


def test_old_index_is_rebuilt(db):
    db.conn.execute("DELETE FROM search")
    db.conn.execute("PRAGMA user_version = 0")
    db.open()
    assert db.list_jobs("kirmizi", 50, 0)[1] == 1
