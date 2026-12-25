import re
from urllib.parse import quote, unquote

import pytest

from app.api.media import disposition
from tests.conftest import AUDIO


def test_health(client):
    body = client.get("/api/health").json()
    assert body["ok"] and body["ytDlpVersion"]
    assert body["model"] == {"transcribe": "ready", "translate": "ready"}


def test_stats(client, api):
    empty = {"transcripts": 0, "seconds": 0, "lastWeek": 0, "running": 0,
             "unsorted": 0, "folders": {}}  # fmt: skip
    assert client.get("/api/stats").json() == empty
    api.until(api.add())
    assert client.get("/api/stats").json() == {
        "transcripts": 1, "seconds": 3.0, "lastWeek": 1, "running": 0,
        "unsorted": 1, "folders": {},
    }  # fmt: skip


def test_rejected_urls(client):
    body = client.post("/api/jobs", json={"urls": ["nope"]}).json()
    assert body["created"] == []
    assert body["rejected"][0]["error"]["code"] == "invalid_url"


def test_range(api):
    job_id = api.add()
    api.until(job_id)
    url, size = f"/api/jobs/{job_id}/audio", len(AUDIO)
    full = api.client.get(url)
    assert (full.status_code, full.content) == (200, AUDIO)
    assert full.headers["content-type"] == "audio/mp4"
    assert full.headers["accept-ranges"] == "bytes"
    for header, start, end in [
        ("bytes=0-0", 0, 0),
        ("bytes=10-19", 10, 19),
        ("bytes=1000-", 1000, size - 1),
        ("bytes=-5", size - 5, size - 1),
        ("bytes=0-999999", 0, size - 1),
    ]:
        part = api.client.get(url, headers={"Range": header})
        assert part.status_code == 206
        assert part.content == AUDIO[start : end + 1]
        assert part.headers["content-range"] == f"bytes {start}-{end}/{size}"
    for header in ("bytes=5000-", "bytes=-0"):
        bad = api.client.get(url, headers={"Range": header})
        assert bad.status_code == 416
        assert bad.headers["content-range"] == f"bytes */{size}"
        assert bad.json()["error"]["code"] == "bad_request"
    for header in ("items=0-1", "bytes=0-1,3-4", "bytes=9-1", "junk"):
        assert api.client.get(url, headers={"Range": header}).status_code == 200


def test_export_and_thumbnail(api, engine):
    engine.title = 'Şapka "x"/..\r\n café'
    job_id = api.add()
    api.until(job_id)
    response = api.client.get(f"/api/jobs/{job_id}/export?format=txt&timestamps=1")
    assert response.text == "[0.0] Merhaba dünya"
    disposition = response.headers["content-disposition"]
    assert 'filename="Sapka x .. cafe.txt"' in disposition
    assert f"filename*=UTF-8''{quote('Şapka x .. café.txt', safe='')}" in disposition
    assert api.client.get(f"/api/jobs/{job_id}/export?format=srt").text.startswith(
        "1\n"
    )
    assert api.client.get(f"/api/jobs/{job_id}/export?lang=english").status_code == 409
    assert api.client.get(f"/api/jobs/{job_id}/export?format=pdf").status_code == 400
    assert api.client.get(f"/api/jobs/{job_id}/thumbnail").content == b"jpg"


def test_upload(api, tmp_path):
    files = [
        ("files", ("../../évil name.MP3", b"sound", "audio/mpeg")),
        ("files", ("notes.exe", b"junk", "application/octet-stream")),
        ("other", ("ignored.mp3", b"x", "audio/mpeg")),
    ]
    body = api.client.post("/api/jobs/upload", files=files).json()
    [job] = body["created"]
    assert job["kind"] == "file" and job["title"] == "../../évil name.MP3"
    assert [r["url"] for r in body["rejected"]] == ["notes.exe"]
    api.until(job["id"])
    assert [p.name for p in (tmp_path / "media" / job["id"]).iterdir()] == [
        "upload.mp3"
    ]
    assert len(list((tmp_path / "media").iterdir())) == 1


def test_upload_cap(client, tmp_path):
    client.app.state.max_upload = 100_000
    files = [
        ("files", ("big.mp3", b"x" * 100_001)),
        ("files", ("ok.mp3", b"x" * 100_000)),
    ]
    body = client.post("/api/jobs/upload", files=files).json()
    assert body["rejected"][0]["error"]["code"] == "file_too_large"
    assert len(body["created"]) == 1
    assert len(list((tmp_path / "media").iterdir())) == 1


def test_truncated_upload_leaves_nothing(client, tmp_path):
    body = b'--b\r\nContent-Disposition: form-data; name="files"; filename="a.mp3"\r\n\r\nabc'
    response = client.post(
        "/api/jobs/upload",
        content=body,
        headers={"Content-Type": "multipart/form-data; boundary=b"},
    )
    assert response.status_code == 400
    assert list((tmp_path / "media").iterdir()) == []


def test_listing_pages_newest_first(api):
    ids = [api.add(str(n)) for n in range(3)]
    body = api.client.get("/api/jobs?limit=2").json()
    assert body["total"] == 3
    assert [j["id"] for j in body["jobs"]] == ids[::-1][:2]


@pytest.mark.parametrize(
    "title",
    [
        "a\uff02\uff1b filename\uff1d\uff02evil.exe",
        "x\uff0a\uff1dUTF-8''evil.exe",
        "gpj.\u202eexe. . ",
        "...",
        None,
    ],
)
def test_export_name_cannot_inject_parameters(title):
    header = disposition(title, ".txt")
    match = re.fullmatch(
        r'attachment; filename="([A-Za-z0-9 ._()-]+)"; '
        r"filename\*=UTF-8''([A-Za-z0-9_.~%-]+)",
        header,
    )
    assert match, header
    for name in (match[1], unquote(match[2])):
        assert name.endswith(".txt") and not name.startswith((".", " "))
        assert "\u202e" not in name


def test_upload_disk_error_is_internal(client, engine):
    def full(path, name):
        raise OSError(28, "No space left on device")

    engine.probe_upload = full
    body = client.post("/api/jobs/upload", files=[("files", ("a.mp3", b"x"))]).json()
    assert body["rejected"][0]["error"]["code"] == "internal"
