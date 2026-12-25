"""Folders: listing, creating, renaming, moving and deleting."""

from fastapi import APIRouter, Response

from app.api.common import JobId, QueueDep, bad_request
from app.schemas import ChangeFolder, CreateFolder, Folder, FolderList, Job, PutInFolder

router = APIRouter(prefix="/api")


@router.get("/folders")
def list_folders(queue: QueueDep) -> FolderList:
    return FolderList(folders=queue.folders.all())


@router.post("/folders", status_code=201)
def create_folder(body: CreateFolder, queue: QueueDep) -> Folder:
    return queue.folders.create(body.name, body.parent_id)


# A folder's id has the form of a job's, and is checked the same way.
@router.patch("/folders/{job_id}")
def change_folder(job_id: JobId, body: ChangeFolder, queue: QueueDep) -> Folder:
    fields = body.model_dump(exclude_unset=True)
    if not fields or fields.get("name", "") is None:
        raise bad_request()
    return queue.folders.change(job_id, fields)


@router.delete("/folders/{job_id}", status_code=204)
def delete_folder(job_id: JobId, queue: QueueDep) -> Response:
    queue.folders.delete(job_id)
    return Response(status_code=204)


@router.put("/jobs/{job_id}/folder")
def put_in_folder(job_id: JobId, body: PutInFolder, queue: QueueDep) -> Job:
    return queue.put_in_folder(job_id, body.folder_id)
