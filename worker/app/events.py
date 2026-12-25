"""Fan-out of server-sent events from any thread to per-client bounded queues."""

import asyncio
import json
import threading
from collections.abc import AsyncIterator, Callable, Iterator
from contextlib import contextmanager

PING_SECONDS = 15.0
QUEUE_SIZE = 1000


def encode(event: str, data: object) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


class Subscriber:
    """One client. All queue access happens on its event loop."""

    def __init__(self, size: int) -> None:
        self.loop = asyncio.get_running_loop()
        self.queue: asyncio.Queue[str | None] = asyncio.Queue(size)
        self.ended = False

    def push(self, message: str | None) -> None:
        if self.ended:
            return
        if message is not None and not self.queue.full():
            self.queue.put_nowait(message)
            return
        # A client this far behind is cut off; on reconnect the snapshot resyncs it.
        self.ended = True
        while not self.queue.empty():
            self.queue.get_nowait()
        self.queue.put_nowait(None)


class Hub:
    def __init__(self, queue_size: int = QUEUE_SIZE) -> None:
        self._size = queue_size
        self._subscribers: set[Subscriber] = set()
        self._lock = threading.Lock()
        self._held = threading.local()
        self.closed = False

    def subscribe(self) -> Subscriber:
        subscriber = Subscriber(self._size)
        with self._lock:
            self._subscribers.add(subscriber)
            if self.closed:
                subscriber.push(None)
        return subscriber

    def unsubscribe(self, subscriber: Subscriber) -> None:
        with self._lock:
            self._subscribers.discard(subscriber)

    def publish(self, event: str, data: object) -> None:
        held = getattr(self._held, "messages", None)
        if held is None:
            self._send(encode(event, data))
        else:
            held.append(encode(event, data))

    @contextmanager
    def held(self) -> Iterator[None]:
        """Send what this thread publishes only once the block ends without an error."""
        self._held.messages = messages = []
        try:
            yield
        finally:
            self._held.messages = None
        for message in messages:
            self._send(message)

    def close(self) -> None:
        self.closed = True
        self._send(None)

    def _send(self, message: str | None) -> None:
        with self._lock:
            for subscriber in list(self._subscribers):
                try:
                    subscriber.loop.call_soon_threadsafe(subscriber.push, message)
                except RuntimeError:  # its loop is gone
                    self._subscribers.discard(subscriber)


async def stream(
    hub: Hub, snapshot: Callable[[], dict], ping: float = PING_SECONDS
) -> AsyncIterator[str]:
    # Subscribe before reading the snapshot so no change can fall between the two.
    subscriber = hub.subscribe()
    try:
        yield encode("snapshot", await asyncio.to_thread(snapshot))
        while True:
            try:
                message = await asyncio.wait_for(subscriber.queue.get(), ping)
            except TimeoutError:
                yield ": ping\n\n"
                continue
            if message is None:
                return
            yield message
    finally:
        hub.unsubscribe(subscriber)
