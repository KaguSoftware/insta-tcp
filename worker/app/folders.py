"""Folders the user sorts transcripts into. Deleting one never deletes a transcript."""

import uuid

from app.db import Database
from app.errors import AppError
from app.events import Hub
from app.schemas import Folder

MAX_LEVELS = 5


def missing() -> AppError:
    return AppError(
        "not_found", "This folder does not exist any more.", "Reload the page.", 404
    )


def refused(message: str, hint: str, status: int = 409) -> AppError:
    return AppError("bad_request", message, hint, status)


class Folders:
    """All calls that change something run under the queue's lock."""

    def __init__(self, db: Database, hub: Hub, lock) -> None:
        self.db = db
        self.hub = hub
        self.lock = lock

    def all(self) -> list[Folder]:
        rows = self.db.conn.execute("SELECT id, name, parent_id FROM folders")
        found = [Folder.model_validate(dict(row), by_name=True) for row in rows]
        return sorted(found, key=lambda f: (f.name.casefold(), f.id))

    def require(self, folder_id: str) -> Folder:
        folder = next((f for f in self.all() if f.id == folder_id), None)
        if folder is None:
            raise missing()
        return folder

    def create(self, name: str, parent_id: str | None) -> Folder:
        with self.lock:
            folder = Folder(id=uuid.uuid4().hex, name=name, parent_id=parent_id)
            self._check(folder)
            with self.db.tx() as conn:
                conn.execute(
                    "INSERT INTO folders (id, name, parent_id) VALUES (?, ?, ?)",
                    [folder.id, folder.name, folder.parent_id],
                )
            self._publish()
        return folder

    def change(self, folder_id: str, fields: dict) -> Folder:
        with self.lock:
            folder = self.require(folder_id).model_copy(update=fields)
            self._check(folder)
            with self.db.tx() as conn:
                conn.execute(
                    "UPDATE folders SET name = ?, parent_id = ? WHERE id = ?",
                    [folder.name, folder.parent_id, folder.id],
                )
            self._publish()
        return folder

    def delete(self, folder_id: str) -> None:
        """What is inside moves to the folder around it, or out of folders altogether."""
        with self.lock:
            parent = self.require(folder_id).parent_id
            with self.db.tx() as conn:
                # Transcripts waiting out an undo move too, so they come back somewhere.
                conn.execute(
                    "UPDATE jobs SET folder_id = ? WHERE folder_id = ?",
                    [parent, folder_id],
                )
                conn.execute(
                    "UPDATE folders SET parent_id = ? WHERE parent_id = ?",
                    [parent, folder_id],
                )
                conn.execute("DELETE FROM folders WHERE id = ?", [folder_id])
            self._publish({"from": folder_id, "to": parent})

    def put(self, job_id: str, folder_id: str | None) -> None:
        # Not an update of the job: what it holds is the same, so nothing read is out of date.
        with self.db.tx() as conn:
            conn.execute(
                "UPDATE jobs SET folder_id = ? WHERE id = ?", [folder_id, job_id]
            )

    def _publish(self, moved: dict | None = None) -> None:
        folders = [folder.model_dump(by_alias=True) for folder in self.all()]
        self.hub.publish("folders", {"folders": folders, "moved": moved})

    def _check(self, folder: Folder) -> None:
        """Whether the folder may have this name in this place."""
        others = {f.id: f for f in self.all() if f.id != folder.id}
        above, at = 0, folder.parent_id
        while at is not None:
            if at == folder.id:
                raise refused(
                    "A folder cannot go inside itself.", "Choose another place for it."
                )
            if at not in others:
                raise missing()
            above, at = above + 1, others[at].parent_id

        def levels(folder_id: str) -> int:
            inside = [f.id for f in others.values() if f.parent_id == folder_id]
            return 1 + max(map(levels, inside), default=0)

        if above + levels(folder.id) > MAX_LEVELS:
            raise refused(
                f"Folders can only be {MAX_LEVELS} levels deep.",
                "Choose a place higher up.",
            )
        if any(
            f.parent_id == folder.parent_id
            and f.name.casefold() == folder.name.casefold()
            for f in others.values()
        ):
            raise refused(
                f"There is already a folder called “{folder.name}” here.",
                "Choose another name.",
            )
