"""Shared dependencies and the ApiError shape for every failure."""

import logging
from typing import Annotated

from fastapi import Depends, FastAPI, Path, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.datastructures import MutableHeaders
from starlette.exceptions import HTTPException

from app.errors import AppError
from app.library import Library
from app.queue import JOB_ID, Queue, missing

log = logging.getLogger("insa.api")


def get_queue(request: Request) -> Queue:
    return request.app.state.queue


def get_library(request: Request) -> Library:
    return request.app.state.library


def get_job_id(job_id: Annotated[str, Path()]) -> str:
    """Ids become folder names, so nothing but uuid4 hex gets any further."""
    if not JOB_ID.fullmatch(job_id):
        raise missing()
    return job_id


QueueDep = Annotated[Queue, Depends(get_queue)]
JobId = Annotated[str, Depends(get_job_id)]
LibraryDep = Annotated[Library, Depends(get_library)]


def failure(error: AppError, headers: dict[str, str] | None = None) -> JSONResponse:
    headers = {"Cache-Control": "no-store"} | (headers or {})
    return JSONResponse({"error": error.as_dict()}, error.status, headers)


class NoStore:
    """Nothing is kept unless its route says otherwise (CONTRACT.md, Caching).

    Plain ASGI, so event streams and uploads pass through untouched.
    """

    def __init__(self, app) -> None:
        self.app = app

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] != "http":
            return await self.app(scope, receive, send)

        async def mark(message) -> None:
            if message["type"] == "http.response.start":
                MutableHeaders(scope=message).setdefault("Cache-Control", "no-store")
            await send(message)

        await self.app(scope, receive, mark)


def bad_request(status: int = 400) -> AppError:
    return AppError(
        "bad_request", "The request was not valid.", "Reload the page.", status
    )


async def _app_error(_: Request, exc: AppError) -> JSONResponse:
    return failure(exc)


async def _invalid(_: Request, __: RequestValidationError) -> JSONResponse:
    return failure(bad_request())


async def _http(_: Request, exc: HTTPException) -> JSONResponse:
    if exc.status_code == 404:
        return failure(
            AppError("not_found", "There is nothing here.", "Reload the page.", 404)
        )
    return failure(bad_request(exc.status_code), exc.headers)


async def _crash(_: Request, exc: Exception) -> JSONResponse:
    log.error("request failed", exc_info=exc)
    return failure(
        AppError(
            "internal", "Something went wrong.", "Try again, or restart the app.", 500
        )
    )


def install_error_handlers(app: FastAPI) -> None:
    app.add_middleware(NoStore)
    app.add_exception_handler(AppError, _app_error)
    app.add_exception_handler(RequestValidationError, _invalid)
    app.add_exception_handler(HTTPException, _http)
    app.add_exception_handler(Exception, _crash)
