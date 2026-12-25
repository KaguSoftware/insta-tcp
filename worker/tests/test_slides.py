"""Picture posts: the job from download to export."""

import io
import zipfile

import pytest

from app.db import Database
from app.events import Hub
from app.queue import Queue
from tests.conftest import Api, wait_for


@pytest.fixture
def pictures(engine):
    engine.items, engine.pictures = 0, 3
    return engine


def jobs(api):
    return api.client.get("/api/jobs").json()["jobs"]


def all_done(api, count):
    return wait_for(
        lambda: (
            len(found := jobs(api)) == count
            and all(j["status"] == "done" for j in found)
            # A video is in the folder while its text is being read.
            and all(j["screen"] in ("none", "done") for j in found)
            and sorted(found, key=lambda j: j["itemIndex"] or 0)
        )
    )


def test_slides_job(api, pictures, tmp_path):
    job_id = api.add()
    job = api.until(job_id)
    assert (job["slides"], job["hasAudio"], job["hasThumbnail"]) == (3, False, True)
    assert (job["duration"], job["language"], job["device"]) == (None, None, None)
    assert (job["itemIndex"], job["translation"]) == (None, "none")
    original = api.client.get(f"/api/jobs/{job_id}/transcript").json()["original"]
    assert [
        (s["id"], s["start"], s["end"], s["text"], s["words"]) for s in original
    ] == [
        (0, 0, 0, "First slide", []),
        (1, 0, 0, "", []),
        (2, 0, 0, "Third slide", []),
    ]
    assert api.client.get("/api/jobs?q=third").json()["total"] == 1
    assert sorted(p.name for p in (tmp_path / "media" / job_id).iterdir()) == [
        "slide-1.jpg",
        "slide-2.jpg",
        "slide-3.jpg",
    ]


def test_pictures_and_thumbnail_are_served(api, pictures):
    job_id = api.add()
    api.until(job_id)
    for number in (1, 3):
        response = api.client.get(f"/api/jobs/{job_id}/slides/{number}")
        assert response.content == f"picture {number}".encode()
        assert response.headers["content-type"] == "image/jpeg"
        assert response.headers["x-content-type-options"] == "nosniff"
    assert api.client.get(f"/api/jobs/{job_id}/thumbnail").content == b"picture 1"
    for bad in ("0", "4", "-1", "x", "01", "1.jpg", "99999999999999999999"):
        response = api.client.get(f"/api/jobs/{job_id}/slides/{bad}")
        assert (response.status_code, response.json()["error"]["code"]) == (
            404,
            "not_found",
        )
    assert api.client.get(f"/api/jobs/{job_id}/audio").status_code == 404


def test_sound_job_has_no_slides(api):
    job_id = api.add()
    assert api.until(job_id)["slides"] is None
    assert api.client.get(f"/api/jobs/{job_id}/slides/1").status_code == 404
    response = api.client.get(f"/api/jobs/{job_id}/export?format=zip")
    assert (response.status_code, response.json()["error"]["code"]) == (
        400,
        "bad_request",
    )


def test_export(api, pictures):
    pictures.title = "Şapka"
    job_id = api.add()
    api.until(job_id)
    url = f"/api/jobs/{job_id}/export"
    text = "Slide 1\nFirst slide\nSlide 2\n\nSlide 3\nThird slide\n"
    plain = api.client.get(url + "?format=txt&timestamps=1")
    assert plain.text == text
    packed = api.client.get(url + "?format=zip")
    assert packed.headers["content-type"] == "application/zip"
    assert 'filename="Sapka.zip"' in packed.headers["content-disposition"]
    with zipfile.ZipFile(io.BytesIO(packed.content)) as archive:
        assert archive.namelist() == [
            "slide-01.jpg",
            "slide-02.jpg",
            "slide-03.jpg",
            "text.txt",
        ]
        assert archive.read("slide-02.jpg") == b"picture 2"
        assert archive.read("text.txt").decode() == text
    assert api.client.get(url + "?format=srt").status_code == 400
    assert api.client.get(url + "?format=zip&lang=english").status_code == 409


def test_translate_leaves_slides_alone(api, pictures):
    job_id = api.add()
    api.until(job_id)
    response = api.client.post(f"/api/jobs/{job_id}/translate")
    assert (response.status_code, response.json()["translation"]) == (200, "none")


def test_live_lines_cancel_and_retry_without_fetching_again(api, pictures, tmp_path):
    pictures.block = True
    job_id = api.add()
    assert pictures.started.wait(5)
    queue = api.client.app.state.queue
    assert api.job(job_id)["status"] == "transcribing"
    assert queue.live["jobId"] == job_id and queue.live["lang"] == "original"
    assert [s["text"] for s in queue.live["segments"]] == ["First slide"]
    assert api.client.get(f"/api/jobs/{job_id}/export").status_code == 409

    cancelled = api.client.post(f"/api/jobs/{job_id}/cancel").json()
    assert (cancelled["status"], cancelled["slides"]) == ("cancelled", 3)
    pictures.block = False
    api.client.post(f"/api/jobs/{job_id}/retry")
    api.until(job_id)
    assert (pictures.fetches, pictures.reads) == (1, 2)


def test_a_failed_read_keeps_the_pictures(api, pictures, tmp_path):
    pictures.fail = RuntimeError("boom")
    job_id = api.add()
    api.until(job_id, value="error")
    assert (tmp_path / "media" / job_id / "slide-3.jpg").is_file()
    pictures.fail = None
    api.client.post(f"/api/jobs/{job_id}/retry")
    api.until(job_id)
    assert pictures.fetches == 1


def test_a_lost_picture_is_fetched_again(api, pictures, tmp_path):
    pictures.fail = RuntimeError("boom")
    job_id = api.add()
    api.until(job_id, value="error")
    (tmp_path / "media" / job_id / "slide-2.jpg").unlink()
    pictures.fail = None
    api.client.post(f"/api/jobs/{job_id}/retry")
    api.until(job_id)
    assert pictures.fetches == 2


def test_delete_while_reading_then_restore(api, pictures):
    pictures.block = True
    job_id = api.add()
    assert pictures.started.wait(5)
    assert api.client.delete(f"/api/jobs/{job_id}").status_code == 204
    assert api.client.get(f"/api/jobs/{job_id}/slides/1").status_code == 404
    pictures.block = False
    assert api.client.post(f"/api/jobs/{job_id}/restore").status_code == 200
    api.until(job_id)
    assert pictures.fetches == 1


def test_interrupted_reading_resumes_after_restart(make_client, pictures, tmp_path):
    pictures.block = True
    first = make_client()
    job_id = Api(first).add()
    assert pictures.started.wait(5)
    first.__exit__(None, None, None)

    # As after a crash, not only a clean stop.
    db = Database(tmp_path / "insa.db")
    db.open()
    db.update(job_id, status="transcribing", attempts=1)
    queue = Queue(db, Hub(), pictures, tmp_path / "media")
    queue.recover()
    assert db.row(job_id)["status"] == "queued"
    assert queue.slide_files(db.row(job_id))
    db.close()

    pictures.block = False
    Api(make_client()).until(job_id)
    assert pictures.fetches == 1


def test_post_with_pictures_and_videos(api, engine, tmp_path):
    engine.items, engine.pictures = 2, 2
    first = api.add()
    slides, one, two = all_done(api, 3)
    assert slides["id"] == first
    assert [j["slides"] for j in (slides, one, two)] == [2, None, None]
    assert [j["hasAudio"] for j in (slides, one, two)] == [False, True, True]
    assert [(j["itemIndex"], j["itemCount"]) for j in (slides, one, two)] == [
        (1, 3),
        (2, 3),
        (3, 3),
    ]
    media = tmp_path / "media"
    assert sorted(p.name for p in (media / first).iterdir()) == [
        "slide-1.jpg",
        "slide-2.jpg",
    ]
    assert sorted(p.name for p in (media / two["id"]).iterdir()) == ["3.jpg", "3.m4a"]
    assert engine.fetches == 1


@pytest.mark.parametrize("part", [0, 1, 2])
def test_fetching_one_part_of_a_split_post_again(api, engine, tmp_path, part):
    engine.items, engine.pictures = 2, 2
    api.add()
    job = all_done(api, 3)[part]
    before = sorted(p.name for p in (tmp_path / "media" / job["id"]).iterdir())
    queue = api.client.app.state.queue
    for path in (tmp_path / "media" / job["id"]).iterdir():
        path.unlink()
    queue.db.update(job["id"], status="error")
    api.client.post(f"/api/jobs/{job['id']}/retry")
    again = api.until(job["id"])
    if again["hasAudio"]:
        api.until(job["id"], "screen", "done")
    assert (again["slides"], again["hasAudio"]) == (job["slides"], job["hasAudio"])
    assert sorted(p.name for p in (tmp_path / "media" / job["id"]).iterdir()) == before
    assert len(jobs(api)) == 3


def test_videos_numbered_by_an_older_version(api, engine, tmp_path):
    """It ignored pictures, so its second video is now the third part of the post."""
    engine.items, engine.pictures = 2, 1
    queue = api.client.app.state.queue
    with queue.lock:
        queue.db.insert(
            id="a" * 32, kind="instagram", url="https://www.instagram.com/p/x/",
            status="error", item_index=2, item_count=2,
        )  # fmt: skip
    api.client.post(f"/api/jobs/{'a' * 32}/retry")
    api.until("a" * 32)
    assert (tmp_path / "media" / ("a" * 32) / "3.m4a").is_file()
    assert api.job("a" * 32)["hasAudio"] is True
