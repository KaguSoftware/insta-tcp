"""Listing, creating and changing jobs."""

from typing import Annotated

from fastapi import APIRouter, Query, Response

from app.api.common import JobId, QueueDep
from app.errors import AppError
from app.schemas import Created, CreateJobs, Job, JobList, Rejected, Transcript

router = APIRouter(prefix="/api/jobs")


@router.get("")
def list_jobs(
    queue: QueueDep,
    q: Annotated[str, Query(max_length=500)] = "",
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0, le=10**9)] = 0,
    folder: Annotated[str | None, Query(max_length=32)] = None,
) -> JobList:
    jobs, total = queue.db.list_jobs(q, limit, offset, folder)
    return JobList(jobs=jobs, total=total)


@router.post("", status_code=201)
def create_jobs(body: CreateJobs, queue: QueueDep) -> Created:
    result = Created(created=[], rejected=[])
    for raw in body.urls:
        try:
            url = queue.engine.normalise_url(raw)
        except AppError as error:
            result.rejected.append(Rejected(url=raw, error=error.as_dict()))
        else:
            job, existed = queue.add_url(url, body.again)
            (result.existing if existed else result.created).append(job)
    return result


@router.get("/{job_id}")
def get_job(job_id: JobId, queue: QueueDep) -> Job:
    return queue.get(job_id)


@router.get("/{job_id}/transcript")
def get_transcript(job_id: JobId, queue: QueueDep) -> Transcript:
    job = queue.get(job_id)
    if job.status != "done":
        raise AppError(
            "not_ready",
            "The transcript is not finished yet.",
            "Wait for the job to finish.",
            409,
        )
    english = (
        queue.db.segments(job_id, "english") if job.translation == "done" else None
    )
    return Transcript(
        job_id=job_id,
        language=job.language,
        original=queue.db.segments(job_id, "original"),
        english=english,
    )


@router.post("/{job_id}/cancel")
def cancel(job_id: JobId, queue: QueueDep) -> Job:
    return queue.cancel(job_id)


@router.post("/{job_id}/retry")
def retry(job_id: JobId, queue: QueueDep) -> Job:
    return queue.retry(job_id)


@router.post("/{job_id}/translate")
def translate(job_id: JobId, queue: QueueDep) -> Job:
    return queue.translate(job_id)


@router.delete("/{job_id}", status_code=204)
def delete(job_id: JobId, queue: QueueDep) -> Response:
    queue.delete(job_id)
    return Response(status_code=204)


@router.post("/{job_id}/restore")
def restore(job_id: JobId, queue: QueueDep) -> Job:
    return queue.restore(job_id)
