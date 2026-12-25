"""A database made by 0.3.0 opens with everything still in it."""

import sqlite3
from contextlib import closing

from app.db import Database

# As worker/app/db.py of v0.3.0 made it.
SCHEMA = """
CREATE TABLE jobs (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, url TEXT, item_index INTEGER,
    item_count INTEGER, status TEXT NOT NULL, progress REAL, title TEXT, author TEXT,
    caption TEXT, duration REAL, language TEXT, device TEXT,
    translation TEXT NOT NULL DEFAULT 'none', translation_progress REAL, error TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, queued_at TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0, deleted_at REAL, audio_file TEXT,
    thumbnail_file TEXT, slides INTEGER, media_key TEXT NOT NULL DEFAULT '0',
    search_row INTEGER, folder_id TEXT
);
CREATE TABLE folders (id TEXT PRIMARY KEY, name TEXT NOT NULL, parent_id TEXT);
CREATE TABLE segments (
    job_id TEXT NOT NULL REFERENCES jobs (id) ON DELETE CASCADE, lang TEXT NOT NULL,
    idx INTEGER NOT NULL, start REAL NOT NULL, "end" REAL NOT NULL, text TEXT NOT NULL,
    words TEXT NOT NULL, PRIMARY KEY (job_id, lang, idx)
);
CREATE INDEX jobs_url ON jobs (url);
CREATE INDEX jobs_live ON jobs (created_at DESC, item_index) WHERE deleted_at IS NULL;
CREATE INDEX jobs_totals
    ON jobs (status, translation, created_at, duration, deleted_at) WHERE deleted_at IS NULL;
CREATE INDEX jobs_active ON jobs (queued_at)
    WHERE (status IN ('queued', 'downloading', 'transcribing') OR translation IN ('queued', 'running'));
CREATE INDEX jobs_folder ON jobs (folder_id) WHERE folder_id IS NOT NULL;
CREATE INDEX jobs_deleted ON jobs (deleted_at) WHERE deleted_at IS NOT NULL;
CREATE VIRTUAL TABLE search USING fts5 (
    job_id UNINDEXED, title, author, caption, text,
    tokenize = 'unicode61 remove_diacritics 2', prefix = '1 2'
);
PRAGMA user_version = 2;

INSERT INTO folders VALUES ('f1', 'Cooking', NULL), ('f2', 'Soup', 'f1');
INSERT INTO jobs (id, kind, url, status, title, author, duration, language, created_at,
                  updated_at, queued_at, audio_file, search_row, folder_id)
VALUES ('a', 'instagram', 'https://www.instagram.com/reel/a/', 'done', 'Mercimek', 'ayşe',
        9.0, 'tr', '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z',
        '2026-01-01T00:00:00.000Z', 'a.m4a', 1, 'f2');
INSERT INTO segments VALUES ('a', 'original', 0, 0, 1, 'Kırmızı mercimek', '[]');
INSERT INTO search (rowid, job_id, title, author, caption, text)
VALUES (1, 'a', 'Mercimek', 'ayşe', '', 'Kirmizi mercimek');
"""


def test_a_030_library_opens_with_nothing_lost(tmp_path):
    path = tmp_path / "insa.db"
    with closing(sqlite3.connect(path)) as old:
        old.executescript(SCHEMA)
    for _ in range(2):  # opening again must change nothing
        db = Database(path)
        db.open()
        [job], total = db.list_jobs("kirmizi", 50, 0)
        assert total == 1
        assert (job.title, job.author, job.folder_id, job.duration) == (
            "Mercimek",
            "ayşe",
            "f2",
            9.0,
        )
        assert job.updated_at == "2026-01-02T00:00:00.000Z"
        assert (job.screen, job.pinned_at, job.used_at, job.note) == (
            "none",
            None,
            None,
            None,
        )
        assert [s.text for s in db.segments("a", "original")] == ["Kırmızı mercimek"]
        assert db.conn.execute("SELECT count(*) FROM folders").fetchone()[0] == 2
        assert db.conn.execute("SELECT count(*) FROM search").fetchone()[0] == 1
        assert db.conn.execute("SELECT count(*) FROM highlights").fetchone()[0] == 0
        stats = db.stats()
        assert (stats.transcripts, stats.unsorted, stats.folders) == (1, 0, {"f2": 1})
        names = {
            row["name"]
            for row in db.conn.execute(
                "SELECT name FROM sqlite_master WHERE type = 'index'"
            )
        }
        assert {"jobs_tally", "jobs_busy", "jobs_pinned"} <= names
        assert not names & {"jobs_totals", "jobs_active", "jobs_sums"}
        db.close()

    db = Database(path)
    db.open()
    db.mark("a", note="Çorba")
    assert db.list_jobs("corba", 50, 0)[1] == 1
    db.close()
