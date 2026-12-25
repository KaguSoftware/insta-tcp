import sqlite3
from contextlib import closing
from datetime import UTC, datetime, timedelta

import pytest

from app import db as db_module
from app.db import Database, now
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


@pytest.fixture
def empty(tmp_path):
    database = Database(tmp_path / "stats.db")
    database.open()
    yield database
    database.close()


def add(database, status, **fields):
    number = database.conn.execute("SELECT count(*) FROM jobs").fetchone()[0]
    database.insert(id=f"{number:032}", kind="file", status=status, **fields)


def counts(database):
    return database.stats().model_dump(by_alias=True)


def test_stats_of_an_empty_library(empty):
    assert counts(empty) == {
        "transcripts": 0, "seconds": 0, "lastWeek": 0, "running": 0,
        "unsorted": 0, "folders": {},
    }  # fmt: skip


def test_stats_over_a_mixed_library(empty):
    add(empty, "done", duration=10.5)
    add(empty, "done", duration=None, slides=3)
    add(empty, "done", duration=2.0, translation="done")
    add(empty, "done", duration=1.0, translation="error")
    add(empty, "done", duration=4.0, translation="queued")
    add(empty, "done", duration=8.0, translation="running")
    add(empty, "error", duration=100.0)
    add(empty, "cancelled", duration=100.0)
    add(empty, "queued")
    add(empty, "downloading")
    add(empty, "transcribing", duration=100.0)
    add(empty, "done", duration=100.0, deleted_at=1.0)
    add(empty, "queued", deleted_at=1.0)
    add(empty, "done", duration=100.0, translation="running", deleted_at=1.0)
    assert counts(empty) == {
        "transcripts": 6, "seconds": 25.5, "lastWeek": 6, "running": 5,
        "unsorted": 11, "folders": {},
    }  # fmt: skip


def test_stats_last_week_includes_exactly_seven_days(empty, monkeypatch):
    class Frozen(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime(2026, 3, 10, 12, 0, tzinfo=UTC)

    monkeypatch.setattr(db_module, "datetime", Frozen)
    week = timedelta(days=7)
    for ago in (timedelta(), week, week + timedelta(milliseconds=1)):
        add(empty, "done", created_at=now(ago))
    stats = empty.stats()
    assert (stats.transcripts, stats.last_week) == (3, 2)


def test_old_rows_get_a_media_key_that_stays(tmp_path):
    with closing(sqlite3.connect(tmp_path / "old.db")) as old:
        old.executescript(OLD_JOBS)
    keys = []
    for _ in range(2):
        db = Database(tmp_path / "old.db")
        db.open()
        keys.append(db.list_jobs("", 50, 0)[0][0].media_key)
        db.close()
    assert keys == ["0", "0"]


def test_search_follows_each_job(db):
    other = "b" * 32
    db.insert(id=other, kind="file", status="done", title="Zeytin")
    db.update("a" * 32, title="Portakal")
    db.update("a" * 32, title="Limon")
    assert [db.list_jobs(q, 50, 0)[1] for q in ("limon", "portakal", "zeytin")] == [
        1,
        0,
        1,
    ]
    db.update(other, deleted_at=0.0)
    db.erase(other)
    assert db.conn.execute("SELECT count(*) FROM search").fetchone()[0] == 1


def test_busy_queries_stay_on_indexes(db):
    seen: list[str] = []
    db.conn.set_trace_callback(seen.append)
    db.list_jobs("", 50, 0)
    db.stats()
    db.snapshot_jobs()
    db.expired(30)
    db.conn.set_trace_callback(None)
    for query in (q for q in seen if q.startswith("SELECT")):
        for row in db.conn.execute(f"EXPLAIN QUERY PLAN {query}"):
            assert row["detail"] != "SCAN jobs", query
