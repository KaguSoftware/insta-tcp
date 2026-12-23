"""Fakes for the media modules, so no network, GPU or models are needed."""

import sys
import threading
import time
from dataclasses import dataclass
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.errors import AppError, Cancelled
from app.main import create_app

PORT = 8210
BASE = f"http://127.0.0.1:{PORT}"
AUDIO = bytes(range(256)) * 4


@dataclass
class Item:
    source_id: str
    index: int
    count: int
    title: str | None
    author: str | None
    caption: str | None
    duration: float | None
    audio_path: Path | None
    thumbnail_path: Path | None


@dataclass
class Seg:
    id: int
    start: float
    end: float
    text: str
    words: list


class FakeEngine:
    def __init__(self):
        self.items = 1
        self.fetches = 0
        self.title = "Kırmızı Şapka café"
        self.text = "Merhaba dünya"
        self.language = "tr"
        self.fail: Exception | None = None
        self.block = False
        self.silent = False
        self.go = threading.Event()
        self.started = threading.Event()
        self.models = {"transcribe": "ready", "translate": "ready"}

    def normalise_url(self, raw):
        if not raw.startswith("https://www.instagram.com/"):
            raise AppError("invalid_url", "Not a link.", "Paste an Instagram link.")
        return raw

    def fetch(self, url, dest, on_progress, cancelled):
        self.fetches += 1
        on_progress(0.5)
        items = []
        for index in range(1, self.items + 1):
            audio = dest / f"{index}.m4a"
            audio.write_bytes(AUDIO)
            thumb = dest / f"{index}.jpg"
            thumb.write_bytes(b"jpg")
            items.append(
                Item(str(index), index, self.items, self.title, "ayşe", "caption", 3.0,
                     audio, thumb)
            )  # fmt: skip
        return items

    def probe_upload(self, path, original_name):
        if path.read_bytes().startswith(b"junk"):
            raise AppError("unsupported_file", "No audio.", "Try another file.")
        return Item("u", 1, 1, original_name, None, None, 3.0, path, None)

    def transcribe(
        self, audio, task, language, on_segment, on_progress, on_info, cancelled
    ):
        assert audio.is_file()
        on_info(self.language, "cpu")
        text = "Hello world" if task == "translate" else self.text
        segment = Seg(0, 0.0, 1.5, text, [{"start": 0.0, "end": 1.5, "text": text}])
        on_segment(segment)
        on_progress(0.5)
        self.started.set()
        while self.block and not self.go.wait(0.01):
            if cancelled():
                raise Cancelled
        if self.fail:
            raise self.fail
        return [] if self.silent else [segment]

    def model_state(self, name):
        return self.models[name]

    def ensure_model(self, name, on_progress):
        on_progress(0.5)
        self.models[name] = "ready"

    def release(self):
        pass

    def to_txt(self, segments, timestamps):
        return "\n".join(
            (f"[{s.start}] " if timestamps else "") + s.text for s in segments
        )

    def to_srt(self, segments):
        return "".join(f"{s.id + 1}\n{s.text}\n\n" for s in segments)


def wait_for(check, timeout=5.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if result := check():
            return result
        time.sleep(0.01)
    raise AssertionError("timed out")


@pytest.fixture
def engine():
    return FakeEngine()


@pytest.fixture
def make_client(tmp_path, engine):
    clients = []

    def make(**kwargs):
        app = create_app(data=tmp_path, engine=engine, port=PORT, **kwargs)
        client = TestClient(app, base_url=BASE, headers={"X-Insa": "1"})
        client.__enter__()
        clients.append(client)
        return client

    yield make
    engine.go.set()
    for client in reversed(clients):
        client.__exit__(None, None, None)


@pytest.fixture
def client(make_client):
    return make_client()


class Api:
    def __init__(self, client):
        self.client = client

    def add(self, name="abc"):
        url = f"https://www.instagram.com/reel/{name}/"
        response = self.client.post("/api/jobs", json={"urls": [url]})
        assert response.status_code == 201, response.text
        return response.json()["created"][0]["id"]

    def job(self, job_id):
        return self.client.get(f"/api/jobs/{job_id}").json()

    def until(self, job_id, field="status", value="done"):
        return wait_for(lambda: (j := self.job(job_id)).get(field) == value and j)


@pytest.fixture
def api(client):
    return Api(client)
