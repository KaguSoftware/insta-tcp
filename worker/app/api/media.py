"""Audio with Range support, thumbnails, slides and downloads."""

import io
import mimetypes
import re
import unicodedata
import zipfile
from collections.abc import Iterator
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import quote

from fastapi import APIRouter, Header, Response
from fastapi.responses import StreamingResponse

from app.api.common import JobId, QueueDep, bad_request, failure
from app.errors import AppError
from app.queue import Queue, slide_name
from app.schemas import Lang

router = APIRouter(prefix="/api/jobs/{job_id}")

TYPES = {
    ".aac": "audio/aac",
    ".flac": "audio/flac",
    ".m4a": "audio/mp4",
    ".m4b": "audio/mp4",
    ".mka": "audio/x-matroska",
    ".mkv": "video/x-matroska",
    ".mov": "video/quicktime",
    ".mp3": "audio/mpeg",
    ".mp4": "video/mp4",
    ".oga": "audio/ogg",
    ".ogg": "audio/ogg",
    ".opus": "audio/ogg",
    ".wav": "audio/wav",
    ".webm": "audio/webm",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
}
CHUNK = 256 * 1024
SAFE = {"X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-cache"}


def content_type(path: Path) -> str:
    suffix = path.suffix.lower()
    return TYPES.get(suffix) or mimetypes.types_map.get(
        suffix, "application/octet-stream"
    )


def parse_range(header: str | None, size: int) -> tuple[int, int] | None:
    """Inclusive byte bounds, or None to send everything. start >= size means unsatisfiable."""
    match = re.fullmatch(r"bytes=(\d{0,18})-(\d{0,18})", (header or "").strip())
    if not match or match.groups() == ("", ""):
        return None  # malformed and multi-range requests may be ignored (RFC 9110)
    first, last = match.groups()
    if not first:
        length = min(int(last), size)
        return (size - length, size - 1) if length else (size, size)
    start = int(first)
    end = min(int(last), size - 1) if last else size - 1
    if last and int(last) < start:
        return None
    return start, end


def read(path: Path, start: int, length: int) -> Iterator[bytes]:
    with path.open("rb") as file:
        file.seek(start)
        while length > 0 and (chunk := file.read(min(CHUNK, length))):
            length -= len(chunk)
            yield chunk


def unavailable() -> AppError:
    return AppError(
        "not_found", "That file is not available.", "Add the post again.", 404
    )


def media_file(queue: QueueDep, job_id: str, column: str) -> Path:
    path = queue.file(queue.require(job_id), column)
    if path is None:
        raise unavailable()
    return path


@router.get("/audio")
def audio(
    job_id: JobId,
    queue: QueueDep,
    range_header: Annotated[str | None, Header(alias="range")] = None,
) -> Response:
    path = media_file(queue, job_id, "audio_file")
    size = path.stat().st_size
    headers = {"Accept-Ranges": "bytes"} | SAFE
    bounds = parse_range(range_header, size)
    status = 200
    start, end = 0, size - 1
    if bounds:
        start, end = bounds
        if start >= size:
            return failure(bad_request(416), {"Content-Range": f"bytes */{size}"})
        status = 206
        headers["Content-Range"] = f"bytes {start}-{end}/{size}"
    headers["Content-Length"] = str(end - start + 1)
    return StreamingResponse(
        read(path, start, end - start + 1), status, headers, content_type(path)
    )


@router.get("/thumbnail")
def thumbnail(job_id: JobId, queue: QueueDep) -> Response:
    path = media_file(queue, job_id, "thumbnail_file")
    return Response(path.read_bytes(), headers=SAFE, media_type=content_type(path))


@router.get("/slides/{number}")
def slide(job_id: JobId, number: str, queue: QueueDep) -> Response:
    row = queue.require(job_id)
    if not re.fullmatch(r"[1-9]\d{0,3}", number) or int(number) > (row["slides"] or 0):
        raise unavailable()
    path = queue.folder(job_id) / slide_name(int(number))
    if not path.is_file():
        raise unavailable()
    return Response(path.read_bytes(), headers=SAFE, media_type="image/jpeg")


def slides_zip(queue: Queue, job_id: str, text: str) -> bytes:
    pictures = queue.slide_files(queue.require(job_id))
    if pictures is None:
        raise unavailable()
    buffer = io.BytesIO()
    # Stored as they are: JPEGs do not get smaller.
    with zipfile.ZipFile(buffer, "w") as archive:
        for number, picture in enumerate(pictures, start=1):
            archive.write(picture, f"slide-{number:02d}.jpg")
        archive.writestr("text.txt", text.encode("utf-8"))
    return buffer.getvalue()


def disposition(title: str | None, suffix: str) -> str:
    # Normalise before filtering: NFKD turns fullwidth quotes and semicolons into the
    # ASCII ones that would end the parameter.
    name = unicodedata.normalize("NFKC", title or "")
    # Control and format characters include the bidi overrides that disguise extensions.
    name = "".join(" " if unicodedata.category(c)[0] == "C" else c for c in name)
    name = re.sub(r'[<>:"/\\|?*]+', " ", name)
    name = " ".join(name.split())[:80].strip(" .") or "transcript"
    plain = unicodedata.normalize("NFKD", name.replace("ı", "i"))
    plain = re.sub(r"[^A-Za-z0-9 ._()-]", "", plain)
    plain = " ".join(plain.split()).strip(" .") or "transcript"
    return (
        f'attachment; filename="{plain}{suffix}"; '
        f"filename*=UTF-8''{quote(name + suffix, safe='')}"
    )


@router.get("/export")
def export(
    job_id: JobId,
    queue: QueueDep,
    format: Literal["txt", "srt", "zip"] = "txt",
    lang: Lang = "original",
    timestamps: Literal["0", "1"] = "0",
) -> Response:
    job = queue.get(job_id)
    if job.status != "done" or (lang == "english" and job.translation != "done"):
        raise AppError(
            "not_ready", "That text is not ready yet.", "Wait for it to finish.", 409
        )
    # Slides have no times for subtitles, and only they have pictures to pack.
    if format == ("srt" if job.slides else "zip"):
        raise bad_request()
    segments = queue.db.segments(job_id, lang)
    headers = SAFE | {"Content-Disposition": disposition(job.title, f".{format}")}
    if format == "zip":
        data = slides_zip(queue, job_id, queue.engine.slides_txt(segments))
        return Response(data, headers=headers, media_type="application/zip")
    if job.slides:
        text, kind = queue.engine.slides_txt(segments), "text/plain"
    elif format == "srt":
        text, kind = queue.engine.to_srt(segments), "application/x-subrip"
    else:
        text, kind = queue.engine.to_txt(segments, timestamps == "1"), "text/plain"
    return Response(
        text.encode("utf-8"), headers=headers, media_type=f"{kind}; charset=utf-8"
    )
