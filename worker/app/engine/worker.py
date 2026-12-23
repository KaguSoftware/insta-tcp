"""Parent side of the model process: start, talk, kill, release when idle."""

import atexit
import json
import logging
import os
import queue
import subprocess
import sys
import threading
from collections.abc import Iterator
from pathlib import Path
from typing import ClassVar

from ..errors import Cancelled

IDLE_SECONDS = 60.0
POLL = 0.1
WORKER_DIR = Path(__file__).resolve().parents[2]

log = logging.getLogger(__name__)


class ChildFailed(Exception):
    pass


class ModelProcess:
    """One warm child. Callers must not use it from two threads at once."""

    command: ClassVar[list[str]] = [sys.executable, "-m", "app.engine.child"]

    def __init__(self) -> None:
        self.process: subprocess.Popen | None = None
        self._replies: queue.Queue = queue.Queue()
        self._guard = threading.RLock()
        self._timer: threading.Timer | None = None
        atexit.register(self.kill)

    def request(self, payload: dict, cancelled) -> Iterator[dict]:
        """Yield the child's messages until "done"."""
        self._stop_timer()
        process = self._ensure_started()
        replies = self._replies
        finished = False
        try:
            try:
                process.stdin.write(json.dumps(payload) + "\n")
                process.stdin.flush()
            except OSError as exc:
                raise ChildFailed("could not reach the model process") from exc
            while True:
                if cancelled():
                    raise Cancelled
                try:
                    message = replies.get(timeout=POLL)
                except queue.Empty:
                    continue
                if message is None:
                    raise ChildFailed(
                        f"model process exited with code {process.wait()}"
                    )
                if message["type"] == "error":
                    raise ChildFailed(message["detail"])
                if message["type"] == "done":
                    finished = True
                    return
                yield message
        finally:
            # Anything but a clean finish leaves the child mid-request: kill it.
            if finished:
                self._start_timer()
            else:
                self.kill()

    def kill(self) -> None:
        with self._guard:
            self._stop_timer()
            process, self.process = self.process, None
            if process is None:
                return
            process.kill()
            process.wait()
            for pipe in (process.stdin, process.stdout):
                try:
                    pipe.close()
                except OSError:
                    pass

    def _ensure_started(self) -> subprocess.Popen:
        with self._guard:
            if self.process is not None and self.process.poll() is None:
                return self.process
            self.kill()
            env = os.environ | {
                "HF_HUB_OFFLINE": "1",
                "PYTHONIOENCODING": "utf-8",
                "PYTHONPATH": os.pathsep.join(
                    filter(None, [str(WORKER_DIR), os.environ.get("PYTHONPATH")])
                ),
            }
            self.process = subprocess.Popen(
                self.command,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                encoding="utf-8",
                cwd=WORKER_DIR,
                env=env,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            self._replies = queue.Queue()
            threading.Thread(
                target=_pump, args=(self.process.stdout, self._replies), daemon=True
            ).start()
            return self.process

    def _start_timer(self) -> None:
        with self._guard:
            self._timer = threading.Timer(IDLE_SECONDS, self._expire)
            self._timer.daemon = True
            self._timer.start()

    def _stop_timer(self) -> None:
        with self._guard:
            if self._timer is not None:
                self._timer.cancel()
                self._timer = None

    def _expire(self) -> None:
        with self._guard:
            # A new request may have cancelled this timer while we waited for the lock.
            if self._timer is threading.current_thread():
                log.info("releasing idle model process")
                self.kill()


def _pump(stream, replies: queue.Queue) -> None:
    try:
        for line in stream:
            replies.put(json.loads(line))
    except (OSError, ValueError):
        log.warning("lost the model process pipe", exc_info=True)
    replies.put(None)
