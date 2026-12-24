"""Health and the event stream."""

from importlib.metadata import version

from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse

from app import __version__
from app.api.common import QueueDep
from app.events import stream
from app.schemas import Health, Models, Stats

router = APIRouter(prefix="/api")


@router.get("/health")
def health(queue: QueueDep) -> Health:
    return Health(
        ok=True,
        version=__version__,
        yt_dlp_version=version("yt-dlp"),
        model=Models(**queue.model_states()),
    )


@router.get("/stats")
def stats(queue: QueueDep) -> Stats:
    return queue.db.stats()


@router.get("/events")
async def events(request: Request, queue: QueueDep) -> StreamingResponse:
    return StreamingResponse(
        stream(request.app.state.hub, queue.snapshot),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )
