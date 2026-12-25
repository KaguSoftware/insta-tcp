import asyncio
import json

from app.events import Hub, stream
from tests.conftest import Api, wait_for


def parse(message):
    name, data = message.strip().split("\n", 1)
    return name.removeprefix("event: "), json.loads(data.removeprefix("data: "))


def test_snapshot_then_updates(client, engine):
    queue, hub = client.app.state.queue, client.app.state.hub

    async def run():
        events = stream(hub, queue.snapshot)
        first = parse(await anext(events))
        job_id = await asyncio.to_thread(Api(client).add)
        seen = []
        # The text on screen is read after the transcript, and says so in events too.
        while not seen or seen[-1][1].get("screen") != "done":
            seen.append(parse(await asyncio.wait_for(anext(events), 5)))
        await asyncio.to_thread(client.delete, f"/api/jobs/{job_id}")
        seen.append(parse(await asyncio.wait_for(anext(events), 5)))
        hub.close()
        assert [m async for m in events] == []
        return first, seen

    (name, snapshot), seen = asyncio.run(run())
    assert name == "snapshot" and snapshot["jobs"] == []
    assert snapshot["model"] == {"transcribe": "ready", "translate": "ready"}
    statuses = [d["status"] for n, d in seen if n == "job"]
    assert list(dict.fromkeys(statuses)) == [
        "queued",
        "downloading",
        "transcribing",
        "done",
    ]
    assert [d["segment"]["text"] for n, d in seen if n == "segment"] == [
        "Merhaba dünya"
    ]
    assert seen[-1][0] == "removed"


def test_slow_client_is_dropped_without_blocking():
    async def run():
        hub = Hub(queue_size=3)
        events = stream(hub, dict)
        await anext(events)
        await asyncio.to_thread(
            lambda: [hub.publish("job", {"n": n}) for n in range(100)]
        )
        assert [m async for m in events] == []
        assert not hub._subscribers

    asyncio.run(run())


def test_ping():
    async def run():
        events = stream(Hub(), dict, ping=0.01)
        await anext(events)
        assert await anext(events) == ": ping\n\n"
        await events.aclose()

    asyncio.run(run())


def test_snapshot_carries_the_lines_heard_so_far(client, engine):
    queue = client.app.state.queue
    engine.block = True
    job_id = Api(client).add()
    assert engine.started.wait(5)
    live = queue.snapshot()["live"]
    assert (live["jobId"], live["lang"]) == (job_id, "original")
    assert [s["text"] for s in live["segments"]] == ["Merhaba dünya"]
    engine.go.set()
    wait_for(lambda: queue.snapshot()["live"] is None)
