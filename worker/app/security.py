"""Keeps other web pages away from the worker: Host, Origin, fetch metadata and X-Insa.

Plain ASGI rather than BaseHTTPMiddleware so streamed responses and uploads pass through
untouched.
"""

import os
import secrets

from starlette.datastructures import Headers
from starlette.responses import JSONResponse

DEFAULT_APP_PORT = 3000


class Security:
    def __init__(self, app, port: int) -> None:
        self.app = app
        # Both are chosen by the desktop app; a development copy sets neither.
        web = int(os.environ.get("INSA_APP_PORT") or DEFAULT_APP_PORT)
        self.origins = frozenset({f"http://127.0.0.1:{web}", f"http://localhost:{web}"})
        self.key = os.environ.get("INSA_APP_KEY", "").encode()
        self.hosts = frozenset({f"127.0.0.1:{port}", f"localhost:{port}"})

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] == "lifespan":
            return await self.app(scope, receive, send)
        if scope["type"] != "http":
            return await send({"type": "websocket.close", "code": 1008})
        if not self.allows(scope["method"], Headers(scope=scope)):
            error = {
                "code": "forbidden",
                "message": "This request was blocked.",
                "hint": "Use the insa-url app.",
            }
            return await JSONResponse({"error": error}, 403)(scope, receive, send)
        await self.app(scope, receive, send)

    def allows(self, method: str, headers: Headers) -> bool:
        if self.key:
            given = headers.get("x-insa-key", "").encode()
            if not secrets.compare_digest(given, self.key):
                return False
        hosts = headers.getlist("host")
        if len(hosts) != 1 or hosts[0].lower() not in self.hosts:
            return False
        if any(origin not in self.origins for origin in headers.getlist("origin")):
            return False
        if any(
            site.lower() == "cross-site" for site in headers.getlist("sec-fetch-site")
        ):
            return False
        return method == "GET" or headers.get("x-insa") == "1"
