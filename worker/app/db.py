"""SQLite storage: one connection per thread, short explicit transactions."""

import json
import re
import sqlite3
import threading
import time
import unicodedata
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path

from app.schemas import Job, Segment, Stats

SCHEMA = """
CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    url TEXT,
    item_index INTEGER,
    item_count INTEGER,
    status TEXT NOT NULL,
    progress REAL,
    title TEXT,
    author TEXT,
    caption TEXT,
    duration REAL,
    language TEXT,
    device TEXT,
    translation TEXT NOT NULL DEFAULT 'none',
    translation_progress REAL,
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    queued_at TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    deleted_at REAL,
    audio_file TEXT,
    thumbnail_file TEXT,
    slides INTEGER,
    media_key TEXT NOT NULL DEFAULT '0',
    search_row INTEGER,
    folder_id TEXT,
    pinned_at TEXT,
    used_at TEXT,
    note TEXT,
    screen TEXT NOT NULL DEFAULT 'none',
    screen_progress REAL,
    screen_error TEXT,
    source_id TEXT
);
CREATE TABLE IF NOT EXISTS highlights (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
    lang TEXT NOT NULL,
    segment INTEGER NOT NULL,
    start INTEGER NOT NULL,
    end_segment INTEGER NOT NULL,
    "end" INTEGER NOT NULL,
    text TEXT NOT NULL,
    note TEXT,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS folders (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    parent_id TEXT
);
CREATE TABLE IF NOT EXISTS segments (
    job_id TEXT NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
    lang TEXT NOT NULL,
    idx INTEGER NOT NULL,
    start REAL NOT NULL,
    "end" REAL NOT NULL,
    text TEXT NOT NULL,
    words TEXT NOT NULL,
    PRIMARY KEY (job_id, lang, idx)
);
"""

# The prefix indexes keep a search of one or two letters from walking the whole vocabulary.
SEARCH_TABLE = """
CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5 (
    job_id UNINDEXED, title, author, caption, text, note,
    tokenize = 'unicode61 remove_diacritics 2', prefix = '1 2'
)
"""

ACTIVE = "(status IN ('queued', 'downloading', 'transcribing') OR translation IN ('queued', 'running') OR screen IN ('queued', 'running'))"
NEWEST = "ORDER BY created_at DESC, item_index ASC, rowid DESC"
# A folder and every folder under it.
INSIDE = (
    "folder_id IN (WITH RECURSIVE under (id) AS (SELECT ? UNION "
    "SELECT folders.id FROM folders JOIN under ON folders.parent_id = under.id) "
    "SELECT id FROM under)"
)

# Made after the columns, which an older database may still lack.
INDEXES = f"""
DROP INDEX IF EXISTS jobs_newest;
DROP INDEX IF EXISTS jobs_totals;
DROP INDEX IF EXISTS jobs_sums;
DROP INDEX IF EXISTS jobs_active;
CREATE INDEX IF NOT EXISTS jobs_url ON jobs (url);
CREATE INDEX IF NOT EXISTS jobs_live ON jobs (created_at DESC, item_index)
    WHERE deleted_at IS NULL;
-- Holds everything stats() reads. deleted_at is last, or SQLite picks this for every list.
CREATE INDEX IF NOT EXISTS jobs_tally
    ON jobs (folder_id, status, translation, screen, created_at, duration, deleted_at)
    WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS jobs_pinned ON jobs (created_at DESC, item_index)
    WHERE pinned_at IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS jobs_busy ON jobs (queued_at) WHERE {ACTIVE};
CREATE INDEX IF NOT EXISTS jobs_folder ON jobs (folder_id) WHERE folder_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS highlights_job ON highlights (job_id);
CREATE INDEX IF NOT EXISTS jobs_deleted ON jobs (deleted_at) WHERE deleted_at IS NOT NULL;
"""

# Columns that databases made by an older version do not have yet.
# Old rows share one media key: their files have not been written since.
ADDED_COLUMNS = {
    "slides": "INTEGER",
    "media_key": "TEXT NOT NULL DEFAULT '0'",
    "search_row": "INTEGER",  # where the job is in the search table
    "folder_id": "TEXT",
    "pinned_at": "TEXT",
    "used_at": "TEXT",
    "note": "TEXT",
    "screen": "TEXT NOT NULL DEFAULT 'none'",
    "screen_progress": "REAL",
    "screen_error": "TEXT",
    "source_id": "TEXT",  # what the site calls the video this job was made from
}

# Dotless i is a separate letter, not an accented one, so the tokenizer keeps it apart
# from i. Folding both sides lets "kirmizi" find "kırmızı" and "istanbul" find "İstanbul".
# Arabic keyboards type yeh and kaf differently from Persian ones; harakat and tatweel
# are optional in writing.
_LETTERS = str.maketrans(
    {"ı": "i", "İ": "i", "ي": "ی", "ى": "ی", "ك": "ک", "\u0640": None, "\u0670": None}
    | dict.fromkeys(map(chr, range(0x064B, 0x0660)))
)
ZWNJ = "\u200c"
# Bump when the search table or its text changes; open() then rebuilds it.
SEARCH_VERSION = 3


def now(ago: timedelta = timedelta()) -> str:
    stamp = datetime.now(UTC) - ago
    return stamp.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def fold(text: str | None) -> str:
    return unicodedata.normalize("NFC", text or "").translate(_LETTERS)


def index_text(text: str | None) -> str:
    """Fold for the index, listing words written with a ZWNJ both split and joined."""
    folded = fold(text)
    joined = [w.replace(ZWNJ, "") for w in folded.split() if ZWNJ in w]
    return " ".join([folded.replace(ZWNJ, " "), *joined])


def _prefix(term: str) -> str:
    return '"' + term.replace('"', '""') + '"*'


def match_query(q: str) -> str | None:
    """Turn free text into an FTS5 query of quoted prefix terms, so no input is syntax."""
    queries = []
    for term in re.split(r"\s+", fold(q).replace("\0", " ")):
        if not any(map(str.isalnum, term)):
            continue
        if ZWNJ in term:
            joined, spaced = term.replace(ZWNJ, ""), term.replace(ZWNJ, " ")
            queries.append(f"({_prefix(joined)} OR {_prefix(spaced)})")
        else:
            queries.append(_prefix(term))
    return " AND ".join(queries) or None


def to_job(row: sqlite3.Row) -> Job:
    data = dict(row)
    for name in ("error", "screen_error"):
        data[name] = json.loads(data[name]) if data[name] else None
    data["has_audio"] = bool(data["audio_file"])
    data["has_thumbnail"] = bool(data["thumbnail_file"])
    return Job.model_validate(data, by_name=True)


class Database:
    def __init__(self, path: Path) -> None:
        self.path = path
        self._local = threading.local()
        self._all: list[sqlite3.Connection] = []
        self._lock = threading.Lock()

    def open(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.conn.executescript(SCHEMA)
        self._add_missing_columns()
        self.conn.executescript(INDEXES)
        self.conn.execute(SEARCH_TABLE)
        if self.conn.execute("PRAGMA user_version").fetchone()[0] != SEARCH_VERSION:
            self._rebuild_search()

    def _rebuild_search(self) -> None:
        with self.tx() as conn:
            conn.execute("DROP TABLE search")
            conn.execute(SEARCH_TABLE)
            conn.execute("UPDATE jobs SET search_row = NULL")
            for row in conn.execute("SELECT id FROM jobs").fetchall():
                self.reindex(row["id"])
            conn.execute(f"PRAGMA user_version = {SEARCH_VERSION}")

    def _add_missing_columns(self) -> None:
        with self.tx() as conn:
            present = {r["name"] for r in conn.execute("PRAGMA table_info(jobs)")}
            for name, kind in ADDED_COLUMNS.items():
                if name not in present:
                    conn.execute(f"ALTER TABLE jobs ADD COLUMN {name} {kind}")

    @property
    def conn(self) -> sqlite3.Connection:
        conn = getattr(self._local, "conn", None)
        if conn is None:
            # check_same_thread is off only so close() can run from the shutdown thread.
            conn = sqlite3.connect(
                self.path, isolation_level=None, timeout=10, check_same_thread=False
            )
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA journal_mode = WAL")
            conn.execute("PRAGMA foreign_keys = ON")
            conn.execute("PRAGMA synchronous = NORMAL")
            self._local.conn = conn
            with self._lock:
                self._all.append(conn)
        return conn

    def close(self) -> None:
        with self._lock:
            for conn in self._all:
                conn.close()
            self._all.clear()
            self._local = threading.local()

    @contextmanager
    def tx(self) -> Iterator[sqlite3.Connection]:
        conn = self.conn
        if conn.in_transaction:
            yield conn
            return
        conn.execute("BEGIN IMMEDIATE")
        try:
            yield conn
        except BaseException:
            conn.execute("ROLLBACK")
            raise
        conn.execute("COMMIT")

    def insert(self, **fields: object) -> None:
        stamp = now()
        row = {"created_at": stamp, "updated_at": stamp, "queued_at": stamp} | fields
        names = ", ".join(row)
        marks = ", ".join("?" * len(row))
        with self.tx() as conn:
            conn.execute(
                f"INSERT INTO jobs ({names}) VALUES ({marks})", list(row.values())
            )
            self.reindex(str(row["id"]))

    def update(self, job_id: str, **fields: object) -> None:
        for name in ("error", "screen_error"):
            if isinstance(fields.get(name), dict):
                fields[name] = json.dumps(fields[name])
        fields["updated_at"] = now()
        sets = ", ".join(f"{name} = ?" for name in fields)
        with self.tx() as conn:
            conn.execute(
                f"UPDATE jobs SET {sets} WHERE id = ?", [*fields.values(), job_id]
            )
            if fields.keys() & {"title", "author", "caption"}:
                self.reindex(job_id)

    def row(self, job_id: str) -> sqlite3.Row | None:
        return self.conn.execute("SELECT * FROM jobs WHERE id = ?", [job_id]).fetchone()

    def rows(self, where: str, args: tuple = (), index: str = "") -> list[sqlite3.Row]:
        table = f"jobs INDEXED BY {index}" if index else "jobs"
        return self.conn.execute(
            f"SELECT * FROM {table} WHERE {where}", args
        ).fetchall()

    def find_post(self, urls: list[str]) -> Job | None:
        """The newest job for any of these addresses that is done or on its way."""
        marks = ", ".join("?" * len(urls))
        # The + keeps SQLite on the url index instead of walking every job by date.
        rows = self.rows(
            f"url IN ({marks}) AND deleted_at IS NULL AND status NOT IN ('error', 'cancelled') "
            "ORDER BY +created_at DESC, item_index ASC, rowid DESC LIMIT 1",
            tuple(urls),
        )
        return to_job(rows[0]) if rows else None

    def list_jobs(
        self,
        q: str,
        limit: int,
        offset: int,
        folder: str | None = None,
        inside: bool = False,
        used: bool | None = None,
        pinned: bool = False,
    ) -> tuple[list[Job], int]:
        """`folder` is a folder's id, "none" for what is in no folder, or None for all."""
        where, args = "deleted_at IS NULL", []
        if folder == "none":
            # The + keeps SQLite walking newest first instead of sorting all of them.
            where += " AND +folder_id IS NULL"
        elif folder is not None:
            where += f" AND {INSIDE}" if inside else " AND folder_id = ?"
            args.append(folder)
        if used is not None:
            where += f" AND used_at IS {'NOT NULL' if used else 'NULL'}"
        if pinned:
            where += " AND pinned_at IS NOT NULL"
        if q.strip():
            query = match_query(q)
            if query is None:
                return [], 0
            # By row number: reading job_id would load each match's whole text. The + makes
            # SQLite walk the jobs newest first and stop at a full page.
            where += (
                " AND +search_row IN (SELECT rowid FROM search WHERE search MATCH ?)"
            )
            args.append(query)
        total = self.conn.execute(
            f"SELECT count(*) FROM jobs WHERE {where}", args
        ).fetchone()[0]
        page = self.rows(f"{where} {NEWEST} LIMIT ? OFFSET ?", (*args, limit, offset))
        return [to_job(row) for row in page], total

    def mark(self, job_id: str, **fields: object) -> None:
        """Change what says nothing about the transcript, so updated_at stays."""
        sets = ", ".join(f"{name} = ?" for name in fields)
        with self.tx() as conn:
            conn.execute(
                f"UPDATE jobs SET {sets} WHERE id = ?", [*fields.values(), job_id]
            )
            if "note" in fields:
                self.reindex(job_id)

    def stats(self) -> Stats:
        rows = self.conn.execute(
            "SELECT folder_id, count(*) AS jobs, "
            "count(*) FILTER (WHERE status = 'done') AS transcripts, "
            "total(duration) FILTER (WHERE status = 'done') AS seconds, "
            "count(*) FILTER (WHERE status = 'done' AND created_at >= ?) AS last_week, "
            f"count(*) FILTER (WHERE {ACTIVE}) AS running "
            "FROM jobs INDEXED BY jobs_tally WHERE deleted_at IS NULL GROUP BY folder_id",
            [now(timedelta(days=7))],
        ).fetchall()
        return Stats(
            transcripts=sum(row["transcripts"] for row in rows),
            seconds=sum(row["seconds"] for row in rows),
            last_week=sum(row["last_week"] for row in rows),
            running=sum(row["running"] for row in rows),
            unsorted=sum(row["jobs"] for row in rows if row["folder_id"] is None),
            folders={r["folder_id"]: r["jobs"] for r in rows if r["folder_id"]},
        )

    def snapshot_jobs(self) -> list[Job]:
        # Two indexed lookups; written as one OR, SQLite would walk every job.
        rows = self.rows(
            f"id IN (SELECT id FROM jobs WHERE deleted_at IS NULL AND {ACTIVE} UNION ALL "
            f"SELECT id FROM (SELECT id FROM jobs WHERE deleted_at IS NULL {NEWEST} LIMIT 50)) "
            f"{NEWEST}"
        )
        return [to_job(row) for row in rows]

    def segments(self, job_id: str, lang: str) -> list[Segment]:
        rows = self.conn.execute(
            "SELECT * FROM segments WHERE job_id = ? AND lang = ? ORDER BY idx",
            [job_id, lang],
        )
        return [
            Segment(
                id=r["idx"],
                start=r["start"],
                end=r["end"],
                text=r["text"],
                words=json.loads(r["words"]),
            )
            for r in rows
        ]

    def replace_segments(self, job_id: str, lang: str, segments: list[Segment]) -> None:
        with self.tx() as conn:
            conn.execute(
                "DELETE FROM segments WHERE job_id = ? AND lang = ?", [job_id, lang]
            )
            conn.executemany(
                "INSERT OR REPLACE INTO segments VALUES (?, ?, ?, ?, ?, ?, ?)",
                [
                    (job_id, lang, s.id, s.start, s.end, s.text,
                     json.dumps([w.model_dump() for w in s.words]))
                    for s in segments
                ],
            )  # fmt: skip
            self.reindex(job_id)

    def clear_segments(self, job_id: str) -> None:
        with self.tx() as conn:
            conn.execute("DELETE FROM segments WHERE job_id = ?", [job_id])
            self.reindex(job_id)

    def reindex(self, job_id: str) -> None:
        with self.tx() as conn:
            job = self.row(job_id)
            if job is None:
                return
            conn.execute(
                "DELETE FROM search WHERE rowid = ? AND job_id = ?",
                [job["search_row"], job_id],
            )
            lines = conn.execute(
                "SELECT text FROM segments WHERE job_id = ? ORDER BY lang DESC, idx",
                [job_id],
            )
            added = conn.execute(
                "INSERT INTO search VALUES (?, ?, ?, ?, ?, ?)",
                [job_id, index_text(job["title"]), index_text(job["author"]), index_text(job["caption"]),
                 index_text("\n".join(line["text"] for line in lines)), index_text(job["note"])],
            )  # fmt: skip
            conn.execute(
                "UPDATE jobs SET search_row = ? WHERE id = ?", [added.lastrowid, job_id]
            )

    def expired(self, older_than: float) -> list[str]:
        limit = time.time() - older_than
        return [
            r["id"]
            for r in self.rows("deleted_at IS NOT NULL AND deleted_at <= ?", (limit,))
        ]

    def erase(self, job_id: str) -> None:
        with self.tx() as conn:
            conn.execute(
                "DELETE FROM search WHERE rowid = "
                "(SELECT search_row FROM jobs WHERE id = ? AND deleted_at IS NOT NULL)",
                [job_id],
            )
            conn.execute(
                "DELETE FROM jobs WHERE id = ? AND deleted_at IS NOT NULL", [job_id]
            )
