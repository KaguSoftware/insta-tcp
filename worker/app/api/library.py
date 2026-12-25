"""Text and ZIP of several transcripts, and highlights."""

from typing import Annotated

from fastapi import APIRouter, Query, Response

from app.api.common import JobId, LibraryDep
from app.api.media import SAFE, disposition
from app.schemas import (
    Bundle,
    ChangeHighlight,
    Highlight,
    HighlightList,
    NewHighlight,
    Selection,
    SelectionText,
)

router = APIRouter(prefix="/api")


@router.post("/text")
def text(body: Selection, library: LibraryDep) -> SelectionText:
    joined, count = library.text(body)
    return SelectionText(text=joined, count=count)


@router.post("/bundle")
def offer_bundle(body: Selection, library: LibraryDep) -> Bundle:
    return Bundle(path=f"/api/bundle/{library.offer_bundle(body)}")


@router.get("/bundle/{token}")
def bundle(token: str, library: LibraryDep) -> Response:
    title, data = library.bundle(token)
    headers = SAFE | {"Content-Disposition": disposition(title, ".zip")}
    return Response(data, headers=headers, media_type="application/zip")


@router.get("/highlights")
def highlights(
    library: LibraryDep,
    job: Annotated[str | None, Query(max_length=32)] = None,
    q: Annotated[str, Query(max_length=500)] = "",
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
    offset: Annotated[int, Query(ge=0, le=10**9)] = 0,
) -> HighlightList:
    return library.highlights(job, q, limit, offset)


@router.post("/jobs/{job_id}/highlights", status_code=201)
def add_highlight(job_id: JobId, body: NewHighlight, library: LibraryDep) -> Highlight:
    return library.add_highlight(job_id, body)


# A highlight's id has the form of a job's, and is checked the same way.
@router.patch("/highlights/{job_id}")
def note_highlight(
    job_id: JobId, body: ChangeHighlight, library: LibraryDep
) -> Highlight:
    return library.note_highlight(job_id, body.note)


@router.delete("/highlights/{job_id}", status_code=204)
def remove_highlight(job_id: JobId, library: LibraryDep) -> Response:
    library.remove_highlight(job_id)
    return Response(status_code=204)
