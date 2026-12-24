"""The worker as the desktop app runs it: a pipe on standard input means "still here"."""

import os
import socket
import subprocess
import sys
import time
import wave
from pathlib import Path

import httpx
import pytest

WORKER = Path(__file__).resolve().parents[1]
KEY = "test-key"


def free_port() -> int:
    with socket.socket() as found:
        found.bind(("127.0.0.1", 0))
        return found.getsockname()[1]


@pytest.fixture
def worker(tmp_path):
    port = free_port()
    env = os.environ | {
        "INSA_HOME": str(tmp_path),
        "INSA_LIFELINE": "1",
        "INSA_APP_KEY": KEY,
        "INSA_WORKER_PORT": str(port),
        "INSA_PORT": str(port),
        "HF_HUB_OFFLINE": "1",
    }
    command = [sys.executable, "-m", "uvicorn", "app.main:app"]
    child = subprocess.Popen(
        [*command, "--host", "127.0.0.1", "--port", str(port)],
        cwd=WORKER,
        env=env,
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    client = httpx.Client(
        base_url=f"http://127.0.0.1:{port}", headers={"X-Insa-Key": KEY, "X-Insa": "1"}
    )
    try:
        for _ in range(300):
            try:
                if client.get("/api/health").status_code == 200:
                    break
            except httpx.TransportError:
                time.sleep(0.1)
        else:
            pytest.fail("the worker did not start")
        yield child, client
    finally:
        client.close()
        child.kill()
        child.wait()


def test_programs_it_starts_do_not_wait_on_the_pipe(worker, tmp_path):
    _, client = worker
    sound = tmp_path / "tone.wav"
    with wave.open(str(sound), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(16000)
        out.writeframes(b"\0\0" * 16000)
    with sound.open("rb") as file:
        answer = client.post("/api/jobs/upload", files={"files": file}, timeout=30)
    assert answer.status_code < 300, answer.text
    assert len(answer.json()["created"]) == 1


def test_it_stops_when_the_pipe_closes(worker):
    child, _ = worker
    child.stdin.close()
    child.wait(timeout=15)
