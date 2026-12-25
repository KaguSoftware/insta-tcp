"""Reading the text shown in a video: following it, the frames, and the job's states."""

import threading
from pathlib import Path

import av
import pytest
from PIL import Image, ImageDraw, ImageFont

from app import ffmpeg, screen
from app.db import Database
from app.errors import AppError, Cancelled
from app.events import Hub
from app.queue import Queue
from tests.conftest import Api, FakeEngine, Seg, wait_for

FONTS = (
    "C:/Windows/Fonts/arial.ttf",
    "/System/Library/Fonts/Supplemental/Arial.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
)

# Following texts from frame to frame


def follow(*frames, length=None):
    """One frame a second: texts, or None for a picture that has not changed."""
    live = []
    tracker = screen._Tracker(live.append)
    for time, texts in enumerate(frames):
        if texts is None:
            tracker.still()
        else:
            found = [t if isinstance(t, tuple) else (t, 0.99) for t in texts]
            tracker.look(float(time), found)
        tracker.pass_on(float(time))
    found = tracker.finish(float(length or len(frames)))
    # Live lines come in the same order, with ids that rise by one.
    assert [s.id for s in live] == list(range(len(found)))
    return [(s.start, s.end, s.text) for s in found]


def test_a_text_is_one_segment_and_keeps_its_best_reading():
    found = follow(
        [("Hello wor1d", 0.7)], [("Hello world", 0.95)], [("Hello worid", 0.8)], []
    )
    assert found == [(0.0, 3.0, "Hello world")]


def test_growing_captions_become_their_final_form():
    found = follow(
        ["Stop"], ["Stop using"], ["Stop using passwords"], None, ["Use a passkey"]
    )
    assert found == [(0.0, 4.0, "Stop using passwords"), (4.0, 5.0, "Use a passkey")]


def test_numbers_make_texts_differ():
    assert follow(["Step 1"], ["Step 2"]) == [
        (0.0, 1.0, "Step 1"),
        (1.0, 2.0, "Step 2"),
    ]


def test_texts_that_come_and_go_together_are_one_segment():
    found = follow(["Title", "Line under it"], None, None, ["Later"])
    assert found == [(0.0, 3.0, "Title\n\nLine under it"), (3.0, 4.0, "Later")]


def test_noise_seen_once_is_dropped():
    found = follow(["Real words", ("xq", 0.99), ("garbled", 0.65)], [], [], [])
    assert found == [(0.0, 1.0, "Real words")]


def test_a_missed_reading_does_not_split_a_text():
    assert follow(["Keep me"], [], ["Keep me"]) == [(0.0, 3.0, "Keep me")]


def test_a_watermark_is_kept_once():
    gap = [[]] * 10
    found = follow(["@chef.mario"], None, *gap, ["@chef.mario"], None)
    assert found == [(0.0, 14.0, "@chef.mario")]
    # An ordinary sentence that comes back much later was shown twice.
    again = "Remember to like and follow for more recipes"
    assert len(follow([again], None, *gap, [again], None)) == 2


def test_a_text_that_stays_is_passed_on_before_the_end():
    live = []
    tracker = screen._Tracker(live.append)
    tracker.look(0.0, [("@someone", 0.99)])
    for time in range(1, screen.HOLD + 1):
        tracker.still()
        tracker.pass_on(float(time))
    assert [s.text for s in live] == ["@someone"]
    [final] = tracker.finish(60.0)
    assert final.end == 60.0


# Frames from the helper process


def clip(path: Path, seconds: float, draw, size=(360, 640), fps=10) -> Path:
    with av.open(str(path), "w") as out:
        stream = out.add_stream("libx264", rate=fps)
        stream.width, stream.height, stream.pix_fmt = *size, "yuv420p"
        for number in range(int(seconds * fps)):
            image = Image.new("RGB", size, (20, 20, 30))
            draw(ImageDraw.Draw(image), number / fps)
            for packet in stream.encode(av.VideoFrame.from_image(image)):
                out.mux(packet)
        for packet in stream.encode(None):
            out.mux(packet)
    return path


def box(drawing, time):
    drawing.rectangle((20, 20, 200, 200) if time < 2 else (100, 300, 300, 500), "white")


def test_frames_once_a_second_and_only_changes(tmp_path):
    video = clip(tmp_path / "a.mp4", 4, box, size=(1440, 2560), fps=5)
    found = list(ffmpeg.frames(video, 720))
    assert [round(time) for time, _, _ in found] == [0, 1, 2, 3]
    assert [bool(picture) for _, _, picture in found] == [True, False, True, False]
    assert found[0][1] == pytest.approx(4.0, abs=0.3)
    (tmp_path / "f.jpg").write_bytes(found[0][2])
    with Image.open(tmp_path / "f.jpg") as image:
        assert image.size == (720, 1280)


def test_frames_of_something_else_fail_and_stopping_early_is_quiet(tmp_path):
    junk = tmp_path / "junk.mp4"
    junk.write_bytes(b"junk" * 100)
    with pytest.raises(ffmpeg.FfmpegError):
        list(ffmpeg.frames(junk, 720))
    video = clip(tmp_path / "a.mp4", 30, box, fps=2)
    frames = ffmpeg.frames(video, 720)
    next(frames)
    frames.close()
    video.unlink()  # Windows refuses while the helper is still running


def test_cancel_and_failure(tmp_path, monkeypatch):
    video = clip(tmp_path / "a.mp4", 3, box)
    with pytest.raises(Cancelled):
        screen.run(video, lambda _: None, lambda _: None, lambda: True)
    monkeypatch.setattr(screen.ocr, "load", lambda: 1 / 0)
    with pytest.raises(AppError) as caught:
        screen.run(video, lambda _: None, lambda _: None, lambda: False)
    assert caught.value.code == "internal"


def test_real_reader_on_a_video(tmp_path):
    font = next((ImageFont.truetype(f, 26) for f in FONTS if Path(f).is_file()), None)
    if font is None:
        pytest.skip("no font")

    def draw(drawing, time):
        words = ["Never", "use", "the", "same", "password"]
        if time < 5:
            shown = " ".join(words[: int(time) + 1])
            drawing.text((10, 300), shown, font=font, fill="white")
        drawing.text((200, 600), "@some.cook", font=font, fill="white")

    video = clip(tmp_path / "a.mp4", 7, draw)
    live, progress = [], []
    found = screen.run(video, live.append, progress.append, lambda: False)
    assert [s.text for s in found] == ["Never use the same password", "@some.cook"]
    assert found[0].start == 0 and found[0].end == pytest.approx(5, abs=1.1)
    assert found[1].end == pytest.approx(7, abs=0.3)
    assert [s.id for s in live] == [0, 1]
    assert progress == sorted(progress) and progress[-1] == 1.0


def test_no_text_is_an_empty_list(tmp_path):
    video = clip(tmp_path / "a.mp4", 3, box)
    assert screen.run(video, lambda _: None, lambda _: None, lambda: False) == []


# The job


class Screens(FakeEngine):
    def __init__(self):
        super().__init__()
        self.shown = "On screen words"
        self.screen_fail: Exception | None = None
        self.hold = False
        self.reading = threading.Event()
        self.videos: list[tuple] = []
        self.order: list[str] = []

    def normalise_url(self, raw):
        if raw.startswith("https://www.youtube.com/"):
            return raw
        return super().normalise_url(raw)

    def transcribe(self, audio, task, *args):
        self.order.append(task)
        return super().transcribe(audio, task, *args)

    def fetch_video(self, url, dest, item_index, source_id, on_progress, cancelled):
        self.videos.append((url, item_index, source_id))
        return super().fetch_video(
            url, dest, item_index, source_id, on_progress, cancelled
        )

    def read_screen(self, video, on_segment, on_progress, cancelled):
        assert video.is_file()
        self.order.append("screen")
        segments = [Seg(0, 1.0, 2.0, self.shown, [])]
        on_segment(segments[0])
        on_progress(0.5)
        self.reading.set()
        while self.hold:
            if cancelled():
                raise Cancelled
            threading.Event().wait(0.01)
        if self.screen_fail:
            raise self.screen_fail
        return segments


@pytest.fixture
def engine():
    return Screens()


def queue_of(api) -> Queue:
    return api.client.app.state.queue


def videos(tmp_path, job_id):
    return list((tmp_path / "media" / job_id).glob("video-*"))


def test_read_by_itself_after_the_transcript(api, engine, tmp_path):
    engine.hold = True
    job_id = api.add()
    assert engine.reading.wait(5)
    job = api.job(job_id)
    assert (job["status"], job["screen"]) == ("done", "running")
    assert queue_of(api).live["lang"] == "screen"
    assert queue_of(api).db.stats().running == 1
    before = job["updatedAt"]
    engine.hold = False
    job = api.until(job_id, "screen", "done")
    assert job["screenProgress"] is None and job["updatedAt"] > before
    assert engine.videos == [("https://www.instagram.com/reel/abc/", None, "1")]
    [line] = queue_of(api).db.segments(job_id, "screen")
    assert (line.text, line.start, line.end) == ("On screen words", 1.0, 2.0)
    assert not videos(tmp_path, job_id)
    assert api.client.get("/api/jobs?q=words").json()["total"] == 1


@pytest.mark.parametrize("change", ["long", "slides", "youtube"])
def test_not_read_by_itself(api, engine, change):
    queue = queue_of(api)
    if change == "slides":
        engine.items, engine.pictures = 0, 2
    with queue.lock:
        kind = "youtube" if change == "youtube" else "instagram"
        url = f"https://www.{kind}.com/reel/x/"
        job_id = queue.add_url(url)[0].id
        if change == "long":
            fetch = engine.fetch

            def long(*args, **kwargs):
                items = fetch(*args, **kwargs)
                items[0].duration = 601
                return items

            engine.fetch = long
    job = api.until(job_id)
    assert (job["screen"], job["kind"]) == ("none", kind)
    asked = api.client.post(f"/api/jobs/{job_id}/screen").json()
    if change == "slides":
        assert asked["screen"] == "none" and not engine.videos
    else:
        api.until(job_id, "screen", "done")


def test_uploads_and_unfinished_jobs(api, engine, tmp_path):
    response = api.client.post(
        "/api/jobs/upload", files=[("files", ("a.mp3", b"sound"))]
    )
    job_id = response.json()["created"][0]["id"]
    assert api.until(job_id)["screen"] == "none"
    assert api.client.post(f"/api/jobs/{job_id}/screen").json()["screen"] == "none"
    engine.block = True
    running = api.add()
    refused = api.client.post(f"/api/jobs/{running}/screen")
    assert (refused.status_code, refused.json()["error"]["code"]) == (409, "not_ready")


def test_a_failure_leaves_the_job_done_and_retry_reads_again(api, engine, tmp_path):
    engine.screen_fail = AppError("network", "No connection.", "Retry.")
    job_id = api.add()
    job = api.until(job_id, "screen", "error")
    assert (job["status"], job["error"], job["translation"]) == ("done", None, "none")
    assert job["screenError"]["code"] == "network"
    assert not videos(tmp_path, job_id)
    engine.screen_fail = None
    api.client.post(f"/api/jobs/{job_id}/retry")
    assert api.until(job_id, "screen", "done")["screenError"] is None


def test_an_unexpected_failure(api, engine):
    engine.screen_fail = RuntimeError("boom")
    job = api.until(api.add(), "screen", "error")
    assert job["screenError"]["code"] == "internal" and job["status"] == "done"


def test_cancel_goes_back_to_none_or_to_the_earlier_result(api, engine, tmp_path):
    engine.hold = True
    job_id = api.add()
    assert engine.reading.wait(5)
    assert api.client.post(f"/api/jobs/{job_id}/cancel").json()["screen"] == "none"
    wait_for(lambda: queue_of(api).running is None)
    assert not videos(tmp_path, job_id)

    engine.hold = False
    api.client.post(f"/api/jobs/{job_id}/screen")
    api.until(job_id, "screen", "done")
    engine.hold = True
    engine.reading.clear()
    api.client.post(f"/api/jobs/{job_id}/screen")
    assert engine.reading.wait(5)
    assert api.client.post(f"/api/jobs/{job_id}/cancel").json()["screen"] == "done"
    assert queue_of(api).db.segments(job_id, "screen")


def test_a_new_link_does_not_wait_for_a_reading(api, engine, tmp_path):
    engine.hold = True
    first = api.add("a")
    assert engine.reading.wait(5)
    second = api.add("b")
    api.until(second, "status", "done")
    queue = queue_of(api)
    wait_for(lambda: queue.paused is None)
    # Still the same reading, with its video and its lines.
    assert queue.running.job_id == first and queue.live["jobId"] == first
    assert api.job(first)["screen"] == "running" and videos(tmp_path, first)
    engine.hold = False
    api.until(first, "screen", "done")
    api.until(second, "screen", "done")
    assert len(engine.videos) == 2


@pytest.mark.parametrize("how", ["cancel", "delete", "batch"])
def test_a_paused_reading_can_be_stopped(api, engine, how):
    engine.hold = True
    first = api.add("a")
    assert engine.reading.wait(5)
    queue = queue_of(api)
    seen = []

    def meanwhile(*args, **kwargs):
        if not seen:
            seen.append(queue.paused.job_id)
            if how == "cancel":
                queue.cancel(first)
            elif how == "delete":
                queue.delete(first)
            else:
                api.client.app.state.library.batch([first], "delete")
        return fetch(*args, **kwargs)

    fetch, engine.fetch = engine.fetch, meanwhile
    second = api.add("b")
    api.until(second, "status", "done")
    assert seen == [first]
    wait_for(lambda: queue.db.row(first)["screen"] != "running")
    assert queue.db.row(first)["screen"] == ("none" if how == "cancel" else "queued")
    assert queue.db.row(second)["status"] == "done"
    engine.hold = False


def test_asking_while_it_waits_changes_nothing(api, engine):
    engine.hold = True
    job_id = api.add()
    assert engine.reading.wait(5)
    assert api.client.post(f"/api/jobs/{job_id}/screen").json()["screen"] == "running"
    engine.hold = False
    api.until(job_id, "screen", "done")
    assert len(engine.videos) == 1


def test_delete_while_reading_then_restore(api, engine):
    engine.hold = True
    job_id = api.add()
    assert engine.reading.wait(5)
    queue = queue_of(api)
    api.client.delete(f"/api/jobs/{job_id}")
    wait_for(lambda: queue.running is None)
    row = queue.db.row(job_id)
    assert (row["screen"], row["attempts"]) == ("queued", 0)
    engine.hold = False
    api.client.post(f"/api/jobs/{job_id}/restore")
    api.until(job_id, "screen", "done")


def test_transcripts_first_then_translations_then_screens(make_client, engine):
    first = make_client(run_queue=False)
    queue = first.app.state.queue
    done = Api(first).add("a")
    queue.db.update(done, status="done", screen="queued", audio_file="1.m4a")
    other = Api(first).add("b")
    queue.db.update(other, status="done", translation="queued", language="tr")
    waiting = Api(first).add("c")
    claimed = []
    while token := queue._claim():
        claimed.append((token.job_id, token.task))
        queue.db.update(
            token.job_id, status="done", translation="none"
        ) if token.task != "screen" else queue.db.update(token.job_id, screen="done")
    assert claimed == [(waiting, "transcribe"), (other, "translate"), (done, "screen")]


def test_shutdown_and_crash_recovery(make_client, engine, tmp_path):
    engine.hold = True
    first = make_client()
    job_id = Api(first).add()
    assert engine.reading.wait(5)
    queue = first.app.state.queue
    queue.stop()
    assert queue.db.row(job_id)["attempts"] == 0
    first.__exit__(None, None, None)

    db = Database(tmp_path / "insa.db")
    db.open()
    again = Queue(db, Hub(), engine, tmp_path / "media")
    left = tmp_path / "media" / job_id / "video-1.mp4"
    left.write_bytes(b"x")
    again.recover()
    row = db.row(job_id)
    assert (row["status"], row["screen"]) == ("done", "queued") and not left.exists()
    db.update(job_id, screen="running", attempts=3)
    again.recover()
    row = db.row(job_id)
    assert (row["status"], row["screen"], row["error"]) == ("done", "error", None)
    assert "three times" in row["screen_error"]
    db.close()


def test_a_failed_job_starts_over(api, engine):
    queue = queue_of(api)
    job_id = api.add()
    api.until(job_id, "screen", "done")
    engine.hold = True
    queue.db.update(job_id, status="error", screen="error")
    with queue.lock:
        job = queue.retry(job_id)
        assert (job.screen, job.screen_error) == ("none", None)


def test_the_folder_that_went_away(api, engine):
    queue = queue_of(api)
    job, _ = queue.add_url("https://www.instagram.com/reel/z/", False, "f" * 32)
    assert job.folder_id is None
    folder = queue.folders.create("Kitchen", None)
    job, _ = queue.add_url("https://www.instagram.com/reel/y/", False, folder.id)
    assert job.folder_id == folder.id


def test_what_the_first_fetch_was_told_goes_with_its_own_job(api, engine, tmp_path):
    engine.items = 2
    fetch = engine.fetch

    def noting(url, dest, *args, **kwargs):
        items = fetch(url, dest, *args, **kwargs)
        for item in items:
            item.entry_path = dest / f"entry-{item.index}.json"
            item.entry_path.write_text("{}")
        return items

    engine.fetch = noting
    engine.hold = True
    api.add()
    jobs = wait_for(
        lambda: len(j := api.client.get("/api/jobs").json()["jobs"]) == 2 and j
    )
    for job in jobs:
        folder = tmp_path / "media" / job["id"]
        own = [f"entry-{job['itemIndex']}.json"]
        # The jobs are there a moment before the copies are cleared away.
        wait_for(lambda f=folder, o=own: [p.name for p in f.glob("entry-*")] == o)
    engine.hold = False
    for job in jobs:
        api.until(job["id"], "screen", "done")
    assert sorted(v[2] for v in engine.videos) == ["1", "2"]
