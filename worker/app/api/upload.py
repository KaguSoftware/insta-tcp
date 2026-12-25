"""Multipart upload, parsed as it arrives.

FastAPI's UploadFile would first spool the whole body to a temp folder and only then let
us look at its size, so the parts are written straight to their job folders here.
"""

import shutil
import uuid
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import BinaryIO

from fastapi import APIRouter, Request, Response
from python_multipart.multipart import MultipartParser, parse_options_header
from starlette.concurrency import run_in_threadpool
from starlette.requests import ClientDisconnect

from app.api.common import QueueDep, bad_request
from app.errors import AppError
from app.queue import Queue
from app.schemas import Created, Rejected

MAX_BYTES = 2 * 1024**3
MAX_FILES = 50
SAFE_SUFFIXES = frozenset(
    [
        ".aac",
        ".aif",
        ".aiff",
        ".amr",
        ".avi",
        ".flac",
        ".m4a",
        ".m4b",
        ".m4v",
        ".mka",
        ".mkv",
        ".mov",
        ".mp3",
        ".mp4",
        ".mpeg",
        ".mpg",
        ".oga",
        ".ogg",
        ".opus",
        ".ts",
        ".wav",
        ".webm",
        ".wma",
        ".wmv",
        ".3gp",
    ]
)

router = APIRouter()


@dataclass
class Upload:
    job_id: str
    name: str  # as sent by the client; shown to the user, never used as a path
    path: Path
    size: int = 0
    too_large: bool = False


class Receiver:
    def __init__(self, media: Path, max_bytes: int) -> None:
        self.media = media
        self.max_bytes = max_bytes
        self.uploads: list[Upload] = []
        self.complete = False
        self.folder_id = b""
        self._in_folder = False
        self._file: BinaryIO | None = None
        self._field = b""
        self._value = b""
        self._disposition = b""

    def callbacks(self) -> dict:
        return {
            "on_part_begin": self._part_begin,
            "on_header_field": self._header_field,
            "on_header_value": self._header_value,
            "on_header_end": self._header_end,
            "on_headers_finished": self._headers_finished,
            "on_part_data": self._part_data,
            "on_part_end": self.close,
            "on_end": self._end,
        }

    def close(self) -> None:
        self._in_folder = False
        if self._file:
            self._file.close()
            self._file = None

    def _part_begin(self) -> None:
        self._field = self._value = self._disposition = b""

    def _header_field(self, data: bytes, start: int, end: int) -> None:
        self._field += data[start:end]

    def _header_value(self, data: bytes, start: int, end: int) -> None:
        self._value += data[start:end]

    def _header_end(self) -> None:
        if self._field.lower() == b"content-disposition":
            self._disposition = self._value
        self._field = self._value = b""

    def _headers_finished(self) -> None:
        _, options = parse_options_header(self._disposition)
        name = options.get(b"filename", b"").decode("utf-8", "replace")
        self._in_folder = options.get(b"name") == b"folder" and not name
        if options.get(b"name") != b"files" or not name:
            return
        if len(self.uploads) >= MAX_FILES:
            raise bad_request()
        suffix = PurePosixPath(name.replace("\\", "/")).suffix.lower()
        job_id = uuid.uuid4().hex
        folder = self.media / job_id
        folder.mkdir(parents=True)
        path = folder / f"upload{suffix if suffix in SAFE_SUFFIXES else '.bin'}"
        self._file = path.open("wb")
        self.uploads.append(Upload(job_id, name, path))

    def _part_data(self, data: bytes, start: int, end: int) -> None:
        # Longer than any id is unknown anyway, so no more than that is kept.
        if self._in_folder and len(self.folder_id) <= 64:
            self.folder_id += data[start : min(end, start + 65)]
        if not self._file:
            return
        upload = self.uploads[-1]
        upload.size += end - start
        if upload.size > self.max_bytes:
            upload.too_large = True
            self.close()
            upload.path.unlink(missing_ok=True)
            return
        self._file.write(data[start:end])

    def _end(self) -> None:
        self.complete = True


async def receive(
    request: Request, media: Path, max_bytes: int
) -> tuple[list[Upload], str | None]:
    kind, options = parse_options_header(request.headers.get("content-type", ""))
    boundary = options.get(b"boundary")
    if kind != b"multipart/form-data" or not boundary:
        raise bad_request()
    receiver = Receiver(media, max_bytes)
    ok = False
    try:
        parser = MultipartParser(boundary, receiver.callbacks())
        async for chunk in request.stream():
            parser.write(chunk)
        parser.finalize()
        ok = receiver.complete and bool(receiver.uploads)
        if not ok:
            raise bad_request()
    except ValueError as exc:
        raise bad_request() from exc
    finally:
        receiver.close()
        if not ok:
            for upload in receiver.uploads:
                shutil.rmtree(upload.path.parent, ignore_errors=True)
    return receiver.uploads, receiver.folder_id.decode("utf-8", "replace") or None


def admit(queue: Queue, uploads: list[Upload], folder_id: str | None) -> Created:
    if folder_id is not None:
        try:
            queue.folders.require(folder_id)
        except AppError:
            for upload in uploads:
                shutil.rmtree(upload.path.parent, ignore_errors=True)
            raise
    result = Created(created=[], rejected=[])
    for upload in uploads:
        try:
            if upload.too_large:
                raise AppError(
                    "file_too_large",
                    "The file is larger than 2 GB.",
                    "Trim or compress it.",
                )
            item = queue.engine.probe_upload(upload.path, upload.name)
            result.created.append(
                queue.add_upload(upload.job_id, item, upload.name, folder_id)
            )
        except Exception as exc:  # noqa: BLE001 - one bad file must not sink the rest
            shutil.rmtree(upload.path.parent, ignore_errors=True)
            if isinstance(exc, OSError):
                exc = AppError(
                    "internal",
                    "This file could not be saved or converted.",
                    "Check that there is free disk space, then try again.",
                )
            elif not isinstance(exc, AppError):
                exc = AppError(
                    "unsupported_file",
                    "This file could not be read.",
                    "Use an audio or video file.",
                )
            result.rejected.append(Rejected(url=upload.name, error=exc.as_dict()))
    return result


@router.post("/api/jobs/upload", status_code=201, response_model=Created)
async def upload(request: Request, queue: QueueDep) -> Created | Response:
    limit = request.app.state.max_upload
    try:
        uploads, folder_id = await receive(request, queue.media, limit)
    except ClientDisconnect:
        # The upload was cancelled. Nobody is left to read this answer.
        return Response(status_code=400)
    return await run_in_threadpool(admit, queue, uploads, folder_id)
