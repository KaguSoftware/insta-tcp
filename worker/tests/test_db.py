import sqlite3
from contextlib import closing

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


# The jobs table as version 0.1.0 made it.
OLD_JOBS = """
CREATE TABLE jobs (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, url TEXT, item_index INTEGER,
    item_count INTEGER, status TEXT NOT NULL, progress REAL, title TEXT, author TEXT,
    caption TEXT, duration REAL, language TEXT, device TEXT,
    translation TEXT NOT NULL DEFAULT 'none', translation_progress REAL, error TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, queued_at TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0, deleted_at REAL, audio_file TEXT,
    thumbnail_file TEXT
);
INSERT INTO jobs (id, kind, status, title, created_at, updated_at, queued_at, audio_file)
VALUES ('old', 'file', 'done', 'Kept', '2026-01-01T00:00:00.000Z',
        '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'audio-1.m4a');
PRAGMA user_version = 1;
"""


def test_database_from_an_older_version_gets_the_new_columns(tmp_path):
    with closing(sqlite3.connect(tmp_path / "old.db")) as old:
        old.executescript(OLD_JOBS)
    for _ in range(2):  # opening again must not try to add them twice
        db = Database(tmp_path / "old.db")
        db.open()
        jobs, total = db.list_jobs("", 50, 0)
        assert (total, jobs[0].title, jobs[0].slides, jobs[0].has_audio) == (
            1,
            "Kept",
            None,
            True,
        )
        db.update("old", slides=4)
        assert db.row("old")["slides"] == 4
        db.update("old", slides=None)
        db.close()


def test_upgraded_and_new_databases_have_the_same_columns(tmp_path):
    with closing(sqlite3.connect(tmp_path / "old.db")) as old:
        old.executescript(OLD_JOBS)
    columns = []
    for name in ("old.db", "new.db"):
        db = Database(tmp_path / name)
        db.open()
        columns.append(
            [tuple(r)[1:] for r in db.conn.execute("PRAGMA table_info(jobs)")]
        )
        db.close()
    assert columns[0] == columns[1]
