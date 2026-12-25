"""The worker: `uv run uvicorn app.main:app --host 127.0.0.1 --port 8210`."""

import os
import signal
import threading
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI

from app import paths
from app.api import folders, jobs, library, media, system, upload
from app.api.common import install_error_handlers
from app.db import Database
from app.events import Hub
from app.library import Library
from app.queue import Engine, Queue
from app.security import Security


def close_on_signal(hub: Hub):
    """End event streams as soon as shutdown is asked for.

    Uvicorn runs the lifespan shutdown only after open responses finish, which an event
    stream never does, so the hub has to hear the signal itself. Returns an undo.
    """
    if threading.current_thread() is not threading.main_thread():
        return lambda: None
    previous = {}
    for name in ("SIGINT", "SIGTERM", "SIGBREAK"):
        number = getattr(signal, name, None)
        handler = signal.getsignal(number) if number else None
        if not callable(handler):
            continue

        def chained(signum, frame, then=handler):
            # Not called directly: the signal may interrupt a thread holding the hub lock.
            threading.Thread(target=hub.close).start()
            then(signum, frame)

        previous[number] = signal.signal(number, chained)

    def undo() -> None:
        for number, handler in previous.items():
            signal.signal(number, handler)

    return undo


def follow_parent() -> None:
    """Stop when standard input closes: whatever started the worker is gone."""
    # Programs the worker starts inherit standard input. On Windows one that touches a
    # pipe somebody is blocked reading hangs, so they get an empty one instead.
    pipe = os.dup(0)
    empty = os.open(os.devnull, os.O_RDONLY)
    os.dup2(empty, 0)
    os.close(empty)

    def wait() -> None:
        try:
            while os.read(pipe, 4096):
                pass
        except OSError:
            pass
        signal.raise_signal(signal.SIGINT)
        # Uvicorn waits for open responses, but never for longer than this.
        timer = threading.Timer(8.0, os._exit, (1,))
        timer.daemon = True
        timer.start()

    threading.Thread(target=wait, daemon=True).start()


def warm_up() -> None:
    """Load yt-dlp early: it takes seconds, and the first link would have to wait for it."""
    from app import download  # noqa: F401


def create_app(
    *,
    data: Path | None = None,
    engine: Engine | None = None,
    port: int | None = None,
    purge_after: float = 30.0,
    run_queue: bool = True,
) -> FastAPI:
    data = data or paths.DATA
    port = port or int(os.environ.get("INSA_PORT") or 8210)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        db = Database(data / "insa.db")
        db.open()
        app.state.hub = Hub()
        app.state.queue = Queue(
            db, app.state.hub, engine or Engine(), data / "media", purge_after
        )
        app.state.library = Library(app.state.queue)
        app.state.queue.start(run_queue)
        if engine is None:
            # Not at once: importing it would slow down the first page.
            head_start = threading.Timer(1.5, warm_up)
            head_start.daemon = True
            head_start.start()
        undo = close_on_signal(app.state.hub)
        if os.environ.get("INSA_LIFELINE") == "1" and engine is None:
            follow_parent()
        try:
            yield
        finally:
            undo()
            app.state.hub.close()
            app.state.queue.stop()
            db.close()

    app = FastAPI(
        title="insa worker",
        lifespan=lifespan,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        redirect_slashes=False,
    )
    app.state.max_upload = upload.MAX_BYTES
    app.add_middleware(Security, port=port)
    install_error_handlers(app)
    for module in (system, upload, folders, jobs, media, library):
        app.include_router(module.router)
    return app


app = create_app()
