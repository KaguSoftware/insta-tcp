"""Marks, changes to several jobs at once, text of several and highlights."""

import io
import secrets
import threading
import time
import unicodedata
import uuid
import zipfile
from contextlib import contextmanager

from app.db import INSIDE, NEWEST, ZWNJ, index_text, now, to_job
from app.errors import AppError
from app.export import clean_name, one_text, several_texts, unique_name
from app.queue import Queue
from app.schemas import (
    FoundHighlight,
    Highlight,
    HighlightList,
    Job,
    NewHighlight,
    Selection,
)

BUNDLE_SECONDS = 300.0
MAX_BUNDLES = 20


def not_found(message: str) -> AppError:
    return AppError("not_found", message, "Reload the page.", 404)


def mismatch() -> AppError:
    return AppError(
        "bad_request",
        "That text is no longer there.",
        "Reload the page and select it again.",
    )


def plain(text: str | None) -> str:
    """For comparing: the same letter folding as the search, without case or accents."""
    split = unicodedata.normalize("NFKD", index_text(text).casefold())
    return "".join(c for c in split if not unicodedata.combining(c))


def between(first: str, last: str, start: int, end: int, same: bool) -> list[str]:
    """The selected parts of the outer lines. Places count characters, not bytes."""
    if start > len(first) or end > len(last) or (same and start >= end):
        raise mismatch()
    return [first[start:end]] if same else [first[start:], last[:end]]


class Library:
    """All calls that change something run under the queue's lock."""

    def __init__(self, queue: Queue) -> None:
        self.queue = queue
        self.db = queue.db
        self.hub = queue.hub
        self.lock = queue.lock
        self._bundles: dict[str, tuple[float, Selection]] = {}  # oldest first
        self._bundle_lock = threading.Lock()

    # Marks

    def _marks(self, row, fields: dict) -> dict:
        """The columns that really change."""
        changes: dict = {}
        for name, column in (("pinned", "pinned_at"), ("used", "used_at")):
            # What is already marked keeps the time it was first marked.
            if name in fields and fields[name] != (row[column] is not None):
                changes[column] = now() if fields[name] else None
        if "note" in fields:
            note = fields["note"] if (fields["note"] or "").strip() else None
            if note != row["note"]:
                changes["note"] = note
        return changes

    def mark(self, job_id: str, fields: dict) -> Job:
        with self.lock:
            changes = self._marks(self.queue.require(job_id), fields)
            if changes:
                self.db.mark(job_id, **changes)
            return self.queue.publish(job_id)

    # Several at once

    @contextmanager
    def _all_or_nothing(self):
        """One transaction. Events and the stop of a running job wait for it to hold."""
        with self.lock:
            stops = [(token, token.cancel) for token in self.queue.tokens()]
            for token, _ in stops:
                # Catches a stop asked for inside, so a failure leaves the job running.
                token.cancel = threading.Event()
            asked = []
            try:
                with self.hub.held(), self.db.tx():
                    yield
                asked = [stop for token, stop in stops if token.cancel.is_set()]
            finally:
                for token, stop in stops:
                    token.cancel = stop
            for stop in asked:
                stop.set()

    def batch(
        self,
        ids: list[str],
        action: str,
        folder_id: str | None = None,
        used: bool | None = None,
    ) -> list[Job]:
        """Do one thing to several jobs and return those changed. Gone ones are skipped."""
        changed: list[Job] = []
        with self._all_or_nothing():
            if action == "folder" and folder_id is not None:
                self.queue.folders.require(folder_id)
            for job_id in dict.fromkeys(ids):
                try:
                    if action == "delete":
                        self.queue.delete(job_id)
                    elif action == "restore":
                        changed.append(self.queue.restore(job_id))
                    else:
                        row = self.queue.require(job_id)
                        if action == "used":
                            changes = self._marks(row, {"used": used})
                        elif row["folder_id"] != folder_id:
                            changes = {"folder_id": folder_id}
                        else:
                            changes = {}
                        if changes:
                            self.db.mark(job_id, **changes)
                            changed.append(self.queue.publish(job_id))
                except AppError as error:
                    if error.code != "not_found":
                        raise
        return changed

    # Text of several

    def check(self, selection: Selection) -> None:
        by_folder = "folder_id" in selection.model_fields_set
        if by_folder == (selection.ids is not None):
            raise AppError(
                "bad_request", "The request was not valid.", "Reload the page."
            )
        if by_folder and selection.folder_id is not None:
            self.queue.folders.require(selection.folder_id)

    def selected(self, selection: Selection) -> list[Job]:
        """The finished transcripts asked for, in the order they are asked for."""
        self.check(selection)
        where, args = "deleted_at IS NULL AND status = 'done'", []
        if selection.used is not None:
            where += f" AND used_at IS {'NOT NULL' if selection.used else 'NULL'}"
        if selection.ids is not None:
            found = []
            for job_id in dict.fromkeys(selection.ids):
                found += self.db.rows(f"{where} AND id = ?", (*args, job_id))
            return [to_job(row) for row in found]
        if selection.folder_id is None:
            where += " AND +folder_id IS NULL"
        else:
            where += f" AND {INSIDE}" if selection.inside else " AND folder_id = ?"
            args.append(selection.folder_id)
        return [to_job(row) for row in self.db.rows(f"{where} {NEWEST}", tuple(args))]

    def text_of(self, job: Job) -> str:
        screen = self.db.segments(job.id, "screen") if job.screen == "done" else []
        return one_text(job, self.db.segments(job.id, "original"), screen)

    def text(self, selection: Selection) -> tuple[str, int]:
        jobs = self.selected(selection)
        return several_texts([self.text_of(job) for job in jobs]), len(jobs)

    def offer_bundle(self, selection: Selection) -> str:
        """Remember what to pack, and return the token that fetches it once."""
        if not self.selected(selection):
            raise AppError(
                "not_ready",
                "There is no finished transcript to download.",
                "Wait for one to finish.",
                409,
            )
        token = secrets.token_urlsafe(32)
        with self._bundle_lock:
            self._drop_old_bundles()
            while len(self._bundles) >= MAX_BUNDLES:
                del self._bundles[next(iter(self._bundles))]
            self._bundles[token] = (time.monotonic() + BUNDLE_SECONDS, selection)
        return token

    def _drop_old_bundles(self) -> None:
        for token, (until, _) in list(self._bundles.items()):
            if until <= time.monotonic():
                del self._bundles[token]

    def bundle(self, token: str) -> tuple[str, bytes]:
        """The ZIP's name and contents."""
        with self._bundle_lock:
            self._drop_old_bundles()
            entry = self._bundles.pop(token, None)
        if entry is None:
            raise AppError(
                "not_found",
                "This download has expired.",
                "Start the download again.",
                404,
            )
        selection = entry[1]
        jobs = self.selected(selection)
        folders = {f.id: f for f in self.queue.folders.all()}
        root = selection.folder_id if selection.ids is None else None
        # Where each folder is in the ZIP, and what is already taken inside each place.
        paths: dict[str | None, str] = {root: "", None: ""}
        taken: dict[str, set[str]] = {}

        def path(folder_id: str | None) -> str:
            if folder_id not in paths:
                folder = folders.get(folder_id)
                if folder is None:
                    return ""
                above = path(folder.parent_id)
                name = clean_name(folder.name, "folder")
                name = unique_name(name, "", taken.setdefault(above, set()))
                paths[folder_id] = f"{above}{name}/"
            return paths[folder_id]

        # Folders take their names first, so a transcript gets the number, not a folder.
        placed = [(path(job.folder_id), job) for job in jobs]
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
            for place, job in placed:
                name = unique_name(
                    clean_name(job.title), ".txt", taken.setdefault(place, set())
                )
                archive.writestr(place + name, self.text_of(job).encode("utf-8"))
        title = folders[root].name if root in folders else "transcripts"
        return title, buffer.getvalue()

    # Highlights

    def highlights(
        self, job_id: str | None, q: str, limit: int, offset: int
    ) -> HighlightList:
        where, args = "jobs.deleted_at IS NULL", []
        if job_id is not None:
            where += " AND highlights.job_id = ?"
            args.append(job_id)
        rows = self.db.conn.execute(
            "SELECT highlights.*, jobs.title, jobs.author FROM highlights "
            f"JOIN jobs ON jobs.id = highlights.job_id WHERE {where} "
            "ORDER BY highlights.created_at DESC, highlights.rowid DESC",
            args,
        ).fetchall()
        if q.strip():
            terms = [plain(term.replace(ZWNJ, "")).strip() for term in q.split()]
            rows = [
                row
                for row in rows
                if all(
                    term in "\n".join(plain(row[k]) for k in ("text", "note", "title"))
                    for term in terms
                )
            ]
        found = [
            FoundHighlight.model_validate(dict(row), by_name=True)
            for row in rows[offset : offset + limit]
        ]
        return HighlightList(highlights=found, total=len(rows))

    def add_highlight(self, job_id: str, new: NewHighlight) -> Highlight:
        with self.lock:
            self.queue.require(job_id)
            lines = {s.id: s.text for s in self.db.segments(job_id, new.lang)}
            first, last = lines.get(new.segment), lines.get(new.end_segment)
            if first is None or last is None or new.segment > new.end_segment:
                raise mismatch()
            same = new.segment == new.end_segment
            parts = between(first, last, new.start, new.end, same)
            if not same:
                parts[1:1] = [
                    text
                    for idx, text in sorted(lines.items())
                    if new.segment < idx < new.end_segment
                ]
            there = " ".join(" ".join(parts).split())
            if not there or there != " ".join(new.text.split()):
                raise mismatch()
            highlight = Highlight(
                **new.model_dump(exclude={"text", "note"}),
                text=there,
                note=new.note if (new.note or "").strip() else None,
                id=uuid.uuid4().hex,
                job_id=job_id,
                created_at=now(),
            )
            values = highlight.model_dump()
            names = ", ".join(f'"{name}"' for name in values)
            with self.db.tx() as conn:
                conn.execute(
                    f"INSERT INTO highlights ({names}) VALUES ({', '.join('?' * len(values))})",
                    list(values.values()),
                )
            self._changed(job_id)
        return highlight

    def _highlight(self, highlight_id: str) -> Highlight:
        """One whose job is still there."""
        row = self.db.conn.execute(
            "SELECT highlights.* FROM highlights JOIN jobs ON jobs.id = highlights.job_id "
            "WHERE highlights.id = ? AND jobs.deleted_at IS NULL",
            [highlight_id],
        ).fetchone()
        if row is None:
            raise not_found("That highlight does not exist any more.")
        return Highlight.model_validate(dict(row), by_name=True)

    def note_highlight(self, highlight_id: str, note: str | None) -> Highlight:
        with self.lock:
            highlight = self._highlight(highlight_id)
            highlight.note = note if (note or "").strip() else None
            with self.db.tx() as conn:
                conn.execute(
                    "UPDATE highlights SET note = ? WHERE id = ?",
                    [highlight.note, highlight_id],
                )
            self._changed(highlight.job_id)
        return highlight

    def remove_highlight(self, highlight_id: str) -> None:
        with self.lock:
            job_id = self._highlight(highlight_id).job_id
            with self.db.tx() as conn:
                conn.execute("DELETE FROM highlights WHERE id = ?", [highlight_id])
            self._changed(job_id)

    def _changed(self, job_id: str) -> None:
        self.hub.publish("highlights", {"jobId": job_id})
