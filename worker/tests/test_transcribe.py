"""The real parent logic against a fake model process."""

import sys
import time

import pytest

from app import models, transcribe
from app.errors import AppError, Cancelled

# Behaviour is chosen by the audio file's name.
CHILD = r"""
import json, os, sys, time

def send(**m):
    print(json.dumps(m), flush=True)

for line in sys.stdin:
    r = json.loads(line)
    name, cuda = os.path.basename(r["audio"]), r["device"] == "cuda"
    if name == "broken" or (name == "cuda-error" and cuda):
        send(type="error", detail="boom")
        continue
    send(type="info", language="tr", duration=10.0)
    if name == "silent":
        send(type="done")
        continue
    send(type="segment", start=0.0, end=5.0, text="Merhaba",
         words=[{"start": 0.0, "end": 1.0, "text": "Merhaba"}])
    if name == "cuda-crash" and cuda:
        os._exit(3)
    if name == "slow":
        time.sleep(30)
    send(type="segment", start=5.0, end=10.0, text=r["task"], words=[])
    send(type="done")
"""


@pytest.fixture(autouse=True)
def fake_child(tmp_path, monkeypatch):
    script = tmp_path / "child.py"
    script.write_text(CHILD)
    monkeypatch.setattr(
        transcribe._process, "command", [sys.executable, "-I", str(script)]
    )
    # Both devices everywhere, so the fallback is tested on a Mac too.
    devices = (("cuda", "int8_float16"), ("cpu", "int8"))
    monkeypatch.setattr(transcribe, "DEVICES", devices)
    monkeypatch.setattr(models, "ensure", lambda name, on_progress: tmp_path / name)
    transcribe.release()
    yield
    transcribe.release()


def run(tmp_path, name, task="transcribe", cancelled=lambda: False, on_segment=None):
    seen = {"segments": [], "progress": [], "info": []}
    result = transcribe.run(
        tmp_path / name,
        task,
        None,
        on_segment or seen["segments"].append,
        seen["progress"].append,
        lambda *info: seen["info"].append(info),
        cancelled,
    )
    return result, seen


def test_segments_progress_and_warm_child(tmp_path):
    result, seen = run(tmp_path, "ok")
    assert [(s.id, s.text) for s in result] == [(0, "Merhaba"), (1, "transcribe")]
    assert result == seen["segments"] and result[0].words[0].text == "Merhaba"
    assert seen["progress"] == [0.5, 1.0, 1.0]
    assert seen["info"] == [("tr", "cuda")]
    pid = transcribe._process.process.pid
    run(tmp_path, "ok", task="translate")
    assert transcribe._process.process.pid == pid


def test_no_speech(tmp_path):
    assert run(tmp_path, "silent")[0] == []


@pytest.mark.parametrize("name", ["cuda-error", "cuda-crash"])
def test_falls_back_to_cpu(tmp_path, name):
    result, seen = run(tmp_path, name)
    assert seen["info"][-1] == ("tr", "cpu")
    assert [s.id for s in result] == [0, 1]


def test_fails_when_both_devices_fail(tmp_path):
    with pytest.raises(AppError) as caught:
        run(tmp_path, "broken")
    assert caught.value.code == "transcription_failed"


def test_cancel_kills_the_child_quickly(tmp_path):
    seen = []
    started = []

    def on_segment(segment):
        started.append(time.monotonic())
        seen.append(transcribe._process.process)

    with pytest.raises(Cancelled):
        run(tmp_path, "slow", cancelled=lambda: bool(started), on_segment=on_segment)
    assert time.monotonic() - started[0] < 2
    assert seen[0].poll() is not None and transcribe._process.process is None


def test_failing_callback_does_not_leave_a_busy_child(tmp_path):
    def explode(segment):
        raise ValueError("queue bug")

    with pytest.raises(ValueError):
        run(tmp_path, "ok", on_segment=explode)
    assert transcribe._process.process is None


def test_idle_child_is_released(tmp_path, monkeypatch):
    monkeypatch.setattr("app.engine.worker.IDLE_SECONDS", 0.1)
    run(tmp_path, "ok")
    child = transcribe._process.process
    child.wait(timeout=5)
    assert transcribe._process.process in (None, child)


def test_preload_leaves_a_warm_child_for_the_first_run(tmp_path, monkeypatch):
    monkeypatch.setattr(models, "state", lambda name: "ready")
    loader = tmp_path / "loader.py"
    loader.write_text(
        CHILD.replace(
            "    r = json.loads(line)\n",
            "    r = json.loads(line)\n"
            "    if r.get('load'):\n"
            "        send(type='done')\n"
            "        continue\n",
        )
    )
    monkeypatch.setattr(
        transcribe._process, "command", [sys.executable, "-I", str(loader)]
    )
    transcribe.preload(lambda: False)
    pid = transcribe._process.process.pid
    assert transcribe._process._timer is not None  # still released when idle
    run(tmp_path, "ok")
    assert transcribe._process.process.pid == pid


def test_preload_needs_the_model_and_stops_on_cancel(tmp_path, monkeypatch):
    monkeypatch.setattr(models, "state", lambda name: "missing")
    transcribe.preload(lambda: False)
    assert transcribe._process.process is None
    monkeypatch.setattr(models, "state", lambda name: "ready")
    transcribe.preload(lambda: True)
    assert transcribe._process.process is None
    # And the process is free again for a run.
    assert run(tmp_path, "silent")[0] == []
