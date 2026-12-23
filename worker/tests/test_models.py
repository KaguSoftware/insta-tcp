import hashlib
import io
import json

import pytest

from app import models, paths
from app.errors import AppError, Cancelled

FILES = {
    "config.json": b"{}",
    "model.bin": bytes(range(256)) * 16,
    "tokenizer.json": b"[]",
    "vocabulary.txt": b"a\nb\n",
}


class Response(io.BytesIO):
    def __init__(self, data, status=200):
        super().__init__(data)
        self.status = status


class Hub:
    def __init__(self):
        self.requests = []
        self.files = dict(FILES)

    def open(self, url, offset=0):
        if "/api/models/" in url:
            entries = [
                {"type": "file", "path": n, "size": len(d)} for n, d in FILES.items()
            ]
            entries[1]["lfs"] = {"oid": hashlib.sha256(FILES["model.bin"]).hexdigest()}
            entries.append({"type": "file", "path": "README.md", "size": 5})
            return Response(json.dumps(entries).encode())
        name = url.rsplit("/", 1)[1]
        self.requests.append((name, offset))
        return Response(self.files[name][offset:], 206 if offset else 200)


@pytest.fixture
def hub(tmp_path, monkeypatch):
    hub = Hub()
    monkeypatch.setattr(paths, "MODELS", tmp_path)
    monkeypatch.setattr(models, "_open", hub.open)
    monkeypatch.setattr(models, "CHUNK", 512)
    monkeypatch.setattr(models.time, "sleep", lambda _: None)
    return hub


def test_download_then_offline(hub):
    seen = []
    folder = models.ensure("translate", seen.append)
    assert models.state("translate") == "ready"
    assert (folder / models.MARKER).is_file() and not (folder / "README.md").exists()
    assert (folder / "model.bin").read_bytes() == FILES["model.bin"]
    assert seen[-1] == 1.0 and seen == sorted(seen)
    hub.requests.clear()
    models.ensure("translate", seen.append)
    assert not hub.requests


def test_interrupted_download_resumes(hub, monkeypatch):
    monkeypatch.setattr(models.time, "monotonic", iter(range(1000)).__next__)

    def stop(progress):
        assert models.state("translate") == "downloading"
        if progress > 0.3:
            raise Cancelled

    with pytest.raises(Cancelled):
        models.ensure("translate", stop)
    assert models.state("translate") == "missing"
    hub.requests.clear()
    models.ensure("translate", lambda _: None)
    name, offset = hub.requests[0]
    assert name == "model.bin" and offset > 0
    assert models.state("translate") == "ready"


def test_dropped_connection_is_continued(hub, monkeypatch):
    hub.files["model.bin"] = FILES["model.bin"][:1000]
    original = hub.open

    def heal(url, offset=0):
        response = original(url, offset)
        if url.endswith("model.bin"):
            hub.files["model.bin"] = FILES["model.bin"]
        return response

    monkeypatch.setattr(models, "_open", heal)
    models.ensure("translate", lambda _: None)
    assert ("model.bin", 1000) in hub.requests


def test_corrupt_file_is_refused(hub):
    hub.files["model.bin"] = bytes(len(FILES["model.bin"]))
    with pytest.raises(AppError) as caught:
        models.ensure("translate", lambda _: None)
    assert caught.value.code == "model_download_failed"
    assert models.state("translate") == "missing"


def test_folder_without_marker_is_recognised(hub, tmp_path):
    folder = tmp_path / "transcribe"
    folder.mkdir()
    for name in ("config.json", "model.bin", "tokenizer.json", "vocabulary.json"):
        (folder / name).write_bytes(b"x")
    assert models.state("transcribe") == "missing"  # no preprocessor_config.json yet
    (folder / "preprocessor_config.json").write_bytes(b"{}")
    assert models.ensure("transcribe", lambda _: None) == folder
    assert not hub.requests
