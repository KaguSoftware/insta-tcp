import time

import pytest

from app.errors import AppError
from tests.conftest import Api, wait_for


def test_success(api):
    job_id = api.add()
    job = api.until(job_id)
    assert (job["language"], job["device"], job["hasAudio"]) == ("tr", "cpu", True)
    transcript = api.client.get(f"/api/jobs/{job_id}/transcript").json()
    assert transcript["original"][0]["words"] and transcript["english"] is None


def test_error_then_retry_without_downloading_again(api, engine):
    engine.fail = AppError("transcription_failed", "No.", "Retry.")
    job_id = api.add()
    assert api.until(job_id, value="error")["error"]["code"] == "transcription_failed"
    assert api.client.get(f"/api/jobs/{job_id}/transcript").status_code == 409
    engine.fail = None
    api.client.post(f"/api/jobs/{job_id}/retry")
    assert api.until(job_id)["error"] is None
    assert engine.fetches == 1
    assert len(api.client.get(f"/api/jobs/{job_id}/transcript").json()["original"]) == 1


def test_unexpected_error_does_not_stop_the_queue(api, engine):
    engine.fail = RuntimeError("boom")
    assert api.until(api.add(), value="error")["error"]["code"] == "internal"
    engine.fail = None
    api.until(api.add("next"))


def test_cancel_running_and_queued(api, engine):
    engine.block = True
    first, second = api.add("one"), api.add("two")
    assert engine.started.wait(5)
    assert api.client.post(f"/api/jobs/{second}/cancel").json()["status"] == "cancelled"
    assert api.client.post(f"/api/jobs/{first}/cancel").json()["status"] == "cancelled"
    engine.block = False
    api.until(api.add("three"))
    assert api.job(first)["status"] == "cancelled"
    assert api.job(second)["status"] == "cancelled"


def test_translate(api, engine):
    engine.models["translate"] = "missing"
    job_id = api.add()
    api.until(job_id)
    assert (
        api.client.post(f"/api/jobs/{job_id}/translate").json()["translation"]
        == "queued"
    )
    api.until(job_id, "translation", "done")
    english = api.client.get(f"/api/jobs/{job_id}/transcript").json()["english"]
    assert english[0]["text"] == "Hello world" and english[0]["words"] == []
    assert api.client.get("/api/jobs?q=hello").json()["total"] == 1


def test_english_is_not_translated(api, engine):
    engine.language = "en"
    job_id = api.add()
    api.until(job_id)
    assert (
        api.client.post(f"/api/jobs/{job_id}/translate").json()["translation"] == "none"
    )


def test_translation_error_and_retry(api, engine):
    job_id = api.add()
    api.until(job_id)
    engine.fail = AppError("transcription_failed", "No.", "Retry.")
    api.client.post(f"/api/jobs/{job_id}/translate")
    assert api.until(job_id, "translation", "error")["status"] == "done"
    engine.fail = None
    api.client.post(f"/api/jobs/{job_id}/retry")
    assert api.until(job_id, "translation", "done")["error"] is None


def test_carousel_downloads_once(api, engine, tmp_path):
    engine.items = 3
    first = api.add()
    jobs = wait_for(
        lambda: (
            (j := api.client.get("/api/jobs").json()["jobs"])
            and len(j) == 3
            and all(x["status"] == "done" for x in j)
            # The video is there while its text is being read.
            and all(x["screen"] == "done" for x in j)
            and j
        )
    )
    assert jobs[0]["id"] == first
    assert [j["itemIndex"] for j in jobs] == [1, 2, 3]
    assert engine.fetches == 1
    for job in jobs:
        folder = tmp_path / "media" / job["id"]
        assert sorted(p.name for p in folder.iterdir()) == [
            f"{job['itemIndex']}.jpg",
            f"{job['itemIndex']}.m4a",
        ]


def test_delete_restore_and_purge(make_client, engine, tmp_path):
    api = Api(make_client(purge_after=0.5))
    job_id = api.add()
    api.until(job_id)
    assert api.client.delete(f"/api/jobs/{job_id}").status_code == 204
    assert api.client.get(f"/api/jobs/{job_id}").status_code == 404
    assert api.client.get("/api/jobs").json()["total"] == 0
    assert api.client.post(f"/api/jobs/{job_id}/restore").json()["status"] == "done"
    api.client.delete(f"/api/jobs/{job_id}")
    wait_for(lambda: not (tmp_path / "media" / job_id).exists())
    assert api.client.post(f"/api/jobs/{job_id}/restore").status_code == 404


@pytest.mark.parametrize("wound_down", [True, False])
def test_delete_then_restore_of_a_running_job_is_an_undo(api, engine, wound_down):
    engine.block = True
    job_id = api.add()
    assert engine.started.wait(5)
    queue = api.client.app.state.queue
    # Holding the lock keeps the old run from finishing before restore arrives.
    with queue.lock:
        queue.delete(job_id)
        if not wound_down:
            assert queue.restore(job_id).status == "queued"
    if wound_down:
        wait_for(lambda: queue.running is None)
        assert queue.db.row(job_id)["attempts"] == 0
        assert api.client.post(f"/api/jobs/{job_id}/restore").status_code == 200
    engine.block = False
    api.until(job_id)


def test_delete_then_restore_of_a_running_translation(api, engine):
    job_id = api.add()
    api.until(job_id)
    engine.started.clear()
    engine.block = True
    api.client.post(f"/api/jobs/{job_id}/translate")
    assert engine.started.wait(5)
    api.client.delete(f"/api/jobs/{job_id}")
    engine.block = False
    api.client.post(f"/api/jobs/{job_id}/restore")
    api.until(job_id, "translation", "done")


def test_a_cancelled_job_stays_cancelled_after_delete_and_restore(api, engine):
    engine.block = True
    job_id = api.add()
    assert engine.started.wait(5)
    queue = api.client.app.state.queue
    with queue.lock:
        queue.cancel(job_id)
        queue.delete(job_id)
        assert queue.restore(job_id).status == "cancelled"


def test_no_speech_has_no_language_and_is_not_translated(api, engine):
    engine.silent = True
    job_id = api.add()
    assert api.until(job_id)["language"] is None
    assert (
        api.client.post(f"/api/jobs/{job_id}/translate").json()["translation"] == "none"
    )


def test_restart_recovery_and_attempt_cap(make_client, engine, tmp_path):
    first = make_client(run_queue=False)
    queue = first.app.state.queue
    ids = {name: Api(first).add(name) for name in ("interrupted", "worn", "gone")}
    for name, attempts in (("interrupted", 1), ("worn", 3)):
        queue.db.update(ids[name], status="downloading", attempts=attempts)
        folder = tmp_path / "media" / ids[name]
        folder.mkdir(parents=True)
        (folder / "half.part").write_bytes(b"x")
    queue.db.update(ids["gone"], deleted_at=time.time())
    orphan = tmp_path / "media" / ("f" * 32)
    orphan.mkdir(parents=True)

    second = Api(make_client(run_queue=False))
    assert second.job(ids["interrupted"])["status"] == "queued"
    assert second.job(ids["worn"])["status"] == "error"
    assert not (tmp_path / "media" / ids["interrupted"]).exists()
    assert not orphan.exists()
    assert second.client.app.state.queue.db.row(ids["gone"]) is None


def test_shutdown_mid_job_requeues_it(make_client, engine):
    engine.block = True
    first = make_client()
    job_id = Api(first).add()
    assert engine.started.wait(5)
    queue = first.app.state.queue
    queue.stop()
    assert queue.db.row(job_id)["attempts"] == 0
    engine.block = False
    assert Api(make_client()).until(job_id)["status"] == "done"


def test_cancel_stops_a_model_download(api, engine):
    engine.models["transcribe"] = "missing"

    def ensure(name, on_progress):
        engine.started.set()
        while not engine.go.wait(0.01):
            on_progress(0.1)

    engine.ensure_model = ensure
    job_id = api.add()
    assert engine.started.wait(5)
    api.client.post(f"/api/jobs/{job_id}/cancel")
    wait_for(lambda: api.client.app.state.queue.running is None)
    assert api.job(job_id)["status"] == "cancelled"


def test_the_model_is_loaded_early_only_when_it_can_help(api, engine):
    api.until(api.add("a"))
    assert len(engine.preloads) == 1
    engine.silent = True
    api.until(api.add("b"))
    engine.silent, engine.models["transcribe"] = False, "missing"
    api.until(api.add("c"))
    assert len(engine.preloads) == 1
