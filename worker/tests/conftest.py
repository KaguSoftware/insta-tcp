"""Fakes for the media modules, so no network, GPU or models are needed."""

import sys
import threading
import time
from dataclasses import dataclass, field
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
    slides: list = field(default_factory=list)


@dataclass
class Seg:
    id: int
    start: float
    end: float
    text: str
    words: list


class FakeEngine:
    def __init__(self):
        self.items = 1  # videos
        self.pictures = 0
        self.words = ["First slide", "", "Third slide"]
        self.reads = 0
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
        self.preloads = []

    def normalise_url(self, raw):
        if not raw.startswith("https://www.instagram.com/"):
            raise AppError("invalid_url", "Not a link.", "Paste an Instagram link.")
        return raw

    def preload(self, cancelled):
        self.preloads.append(cancelled)

    def fetch(self, url, dest, on_progress, cancelled, on_sound=None):
        self.fetches += 1
        if on_sound and self.items and not self.silent:
            on_sound()
        on_progress(0.5)
        items = []
        count = self.items + bool(self.pictures)
        if self.pictures:
            slides = [dest / f"slide-{n}.jpg" for n in range(1, self.pictures + 1)]
            for number, path in enumerate(slides, start=1):
                path.write_bytes(f"picture {number}".encode())
            items.append(
                Item("p", 1, count, self.title, "ayşe", "caption", None, None,
                     slides[0], slides)
            )  # fmt: skip
        for index in range(len(items) + 1, count + 1):
            audio = dest / f"{index}.m4a"
            audio.write_bytes(AUDIO)
            thumb = dest / f"{index}.jpg"
            thumb.write_bytes(b"jpg")
            items.append(
                Item(str(index), index, count, self.title, "ayşe", "caption", 3.0,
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

    def read_slides(self, pictures, on_segment, on_progress, cancelled):
        assert all(path.is_file() for path in pictures)
        self.reads += 1
        segments = []
        for number in range(len(pictures)):
            text = self.words[number % len(self.words)]
            segments.append(Seg(number, 0.0, 0.0, text, []))
            on_segment(segments[-1])
            on_progress((number + 1) / len(pictures))
            self.started.set()
            while self.block and not self.go.wait(0.01):
                if cancelled():
                    raise Cancelled
        if self.fail:
            raise self.fail
        return segments

    def slides_txt(self, segments):
        return "".join(f"Slide {s.id + 1}\n{s.text}\n" for s in segments)

    def model_state(self, name):
        return self.models[name]

    def ensure_model(self, name, on_progress):
        on_progress(0.5)
        self.models[name] = "ready"

    def fetch_video(self, url, dest, item_index, source_id, on_progress, cancelled):
        video = dest / "video-1.mp4"
        dest.mkdir(parents=True, exist_ok=True)
        video.write_bytes(b"video")
        on_progress(1.0)
        return video

    def read_screen(self, video, on_segment, on_progress, cancelled):
        assert video.is_file()
        return []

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
