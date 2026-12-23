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
