"""Cache headers, ETags and small covers (CONTRACT.md, Caching)."""

import threading
from pathlib import Path

import pytest
from PIL import Image

from app import covers
from tests.conftest import AUDIO, wait_for

FOREVER = "private, max-age=31536000, immutable"
CHECKED = "private, no-cache"


def jpeg(path: Path, size=(1080, 1350), turned=False) -> None:
    picture = Image.new("RGB", size, (90, 120, 30))
    exif = picture.getexif()
    if turned:
        exif[0x0112] = 6
    picture.save(path, "JPEG", exif=exif)


@pytest.fixture
def done(api, engine, tmp_path):
    """A finished post with two slides and a video, with real pictures."""
    engine.pictures = 2
    api.add()
    jobs = wait_for(
        lambda: (
            (found := api.client.get("/api/jobs").json()["jobs"])
            and len(found) == 2
            and all(job["status"] == "done" for job in found)
            and found
        )
    )
    slides, video = sorted(jobs, key=lambda job: job["itemIndex"])
    for path in (
        tmp_path / "media" / slides["id"] / "slide-1.jpg",
        tmp_path / "media" / video["id"] / "2.jpg",
    ):
        jpeg(path)
    return slides, video


def addresses(slides, video):
    return [
        f"/api/jobs/{video['id']}/thumbnail",
        f"/api/jobs/{video['id']}/thumbnail?size=small",
        f"/api/jobs/{slides['id']}/slides/1",
    ]


def with_v(url, key):
    return f"{url}{'&' if '?' in url else '?'}v={key}"


def test_pictures_are_kept_for_good_only_under_their_own_key(api, done):
    slides, video = done
    assert slides["mediaKey"] != video["mediaKey"] != "0"
    for url, job in zip(addresses(*done), (video, video, slides), strict=True):
        right = api.client.get(with_v(url, job["mediaKey"]))
        assert (right.status_code, right.headers["cache-control"]) == (200, FOREVER)
        tag = right.headers["etag"]
        assert tag.startswith('"') and tag.endswith('"')
        for other in (url, with_v(url, "stale"), with_v(url, "")):
            answer = api.client.get(other)
            assert answer.headers["cache-control"] == CHECKED
            assert answer.headers["etag"] == tag
            assert answer.headers["content-type"] == "image/jpeg"
            for given in (tag, f'"x", W/{tag}', "*"):
                again = api.client.get(other, headers={"If-None-Match": given})
                assert (again.status_code, again.content) == (304, b"")
                assert again.headers["etag"] == tag
                assert again.headers["cache-control"] == CHECKED
            assert api.client.get(other, headers={"If-None-Match": '"x"'}).content


def test_a_304_reads_nothing(api, done, monkeypatch):
    url = addresses(*done)[0]
    tag = api.client.get(url).headers["etag"]
    monkeypatch.setattr(Path, "read_bytes", lambda self: pytest.fail("read"))
    assert api.client.get(url, headers={"If-None-Match": tag}).status_code == 304


def test_audio_is_checked_every_time(api, done):
    url = f"/api/jobs/{done[1]['id']}/audio"
    full = api.client.get(f"{url}?v={done[1]['mediaKey']}")
    tag = full.headers["etag"]
    assert full.headers["cache-control"] == CHECKED
    again = api.client.get(url, headers={"If-None-Match": tag, "Range": "bytes=0-1"})
    assert (again.status_code, again.content) == (304, b"")

    part = api.client.get(url, headers={"Range": "bytes=2-5", "If-Range": tag})
    assert (part.status_code, part.content) == (206, AUDIO[2:6])
    assert part.headers["etag"] == tag
    for stale in ('"old"', f"W/{tag}", "Thu, 01 Jan 2026 00:00:00 GMT"):
        whole = api.client.get(url, headers={"Range": "bytes=2-5", "If-Range": stale})
        assert (whole.status_code, whole.content) == (200, AUDIO)


def test_everything_else_is_not_stored(api, done):
    job_id = done[1]["id"]
    for url in (
        "/api/health",
        "/api/jobs",
        "/api/stats",
        f"/api/jobs/{job_id}",
        f"/api/jobs/{job_id}/transcript",
        f"/api/jobs/{job_id}/export",
        f"/api/jobs/{'0' * 32}",
        f"/api/jobs/{'0' * 32}/thumbnail",
        "/api/nothing",
    ):
        assert api.client.get(url).headers["cache-control"] == "no-store", url
    blocked = api.client.get("/api/health", headers={"Host": "evil.example"})
    assert (blocked.status_code, blocked.headers["cache-control"]) == (403, "no-store")
    assert (
        api.client.delete(f"/api/jobs/{job_id}").headers["cache-control"] == "no-store"
    )


def test_small_covers(api, done, tmp_path):
    video = done[1]
    folder = tmp_path / "media" / video["id"]
    url = f"/api/jobs/{video['id']}/thumbnail?size=small"
    first = api.client.get(url)
    with Image.open(folder / covers.SMALL) as small:
        assert small.size == (480, 600)
    assert first.content == (folder / covers.SMALL).read_bytes()
    assert len(first.content) < (folder / "2.jpg").stat().st_size
    made = (folder / covers.SMALL).stat().st_ino
    assert api.client.get(url).headers["etag"] == first.headers["etag"]
    assert (folder / covers.SMALL).stat().st_ino == made  # not made twice
    assert not list(folder.glob("*.part"))

    # Written again, so the old copy no longer stands for it.
    jpeg(folder / "2.jpg", (900, 900))
    api.client.get(url)
    with Image.open(folder / covers.SMALL) as small:
        assert small.size == (480, 480)

    # Deleting the job takes the copy with the folder.
    api.client.delete(f"/api/jobs/{video['id']}")
    api.client.app.state.queue.purge(0)
    assert not folder.exists()


@pytest.mark.parametrize(
    ("size", "turned", "expected"),
    [
        ((480, 900), False, None),
        ((300, 300), False, None),
        ((900, 400), True, None),  # 400 wide once stood up
        ((1600, 900), True, (480, 853)),
        ((481, 481), False, (480, 480)),
    ],
)
def test_small_cover_sizes(tmp_path, size, turned, expected):
    original = tmp_path / "thumb.jpg"
    jpeg(original, size, turned)
    made = covers.small(original)
    if expected is None:
        assert made == original
    else:
        with Image.open(made) as picture:
            assert picture.size == expected


def test_a_picture_that_cannot_be_read_is_served_as_it_is(api, done, tmp_path):
    video = done[1]
    folder = tmp_path / "media" / video["id"]
    (folder / "2.jpg").write_bytes(b"not a picture")
    answer = api.client.get(f"/api/jobs/{video['id']}/thumbnail?size=small")
    assert (answer.status_code, answer.content) == (200, b"not a picture")
    assert not (folder / covers.SMALL).exists()
    assert not list(folder.glob("*.part"))


def test_two_requests_for_one_small_cover(tmp_path):
    original = tmp_path / "thumb.jpg"
    jpeg(original, (2000, 2000))
    made: list[Path] = []
    threads = [
        threading.Thread(target=lambda: made.append(covers.small(original)))
        for _ in range(8)
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert len(made) == 8 and set(made) <= {tmp_path / covers.SMALL, original}
    with Image.open(tmp_path / covers.SMALL) as picture:
        assert picture.size == (480, 480)
    assert sorted(p.name for p in tmp_path.iterdir() if "part" in p.name) == []


def test_media_key_changes_when_files_are_written_again(api, engine, tmp_path):
    job_id = api.add()
    first = api.until(job_id)["mediaKey"]
    (tmp_path / "media" / job_id / "1.m4a").unlink()
    api.client.app.state.queue.db.update(job_id, status="error")
    api.client.post(f"/api/jobs/{job_id}/retry")
    assert api.until(job_id)["mediaKey"] != first
