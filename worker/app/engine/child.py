"""Model process. Reads one JSON request per line, streams JSON messages back.

It lives in its own process so that a native CUDA crash cannot take the worker
down, cancelling is a kill, and exiting returns all VRAM.
"""

import gc
import json
import os
import queue
import sys
import threading
import traceback

from .cuda import add_dll_directories


def _isolate_stdio():
    """Keep the protocol pipes private.

    Libraries print to stdout, and on Windows a DLL probing the stdin handle can
    hang while another thread is blocked reading it.
    """
    requests = os.fdopen(os.dup(0), encoding="utf-8")
    replies = os.fdopen(os.dup(1), "w", encoding="utf-8")
    devnull = os.open(os.devnull, os.O_RDONLY)
    os.dup2(devnull, 0)
    os.dup2(2, 1)
    sys.stdout = sys.stderr
    return requests, replies


def main() -> None:
    requests, replies = _isolate_stdio()
    add_dll_directories()
    from faster_whisper import WhisperModel

    inbox: queue.Queue = queue.Queue()

    def read() -> None:
        for line in requests:
            inbox.put(json.loads(line))
        os._exit(0)  # the parent is gone; do not linger holding VRAM

    threading.Thread(target=read, daemon=True).start()

    def send(**message) -> None:
        replies.write(json.dumps(message) + "\n")
        replies.flush()

    loaded, model = None, None
    while True:
        request = inbox.get()
        try:
            key = (request["model"], request["device"], request["compute"])
            if key != loaded:
                loaded, model = None, None
                gc.collect()
                model = WhisperModel(key[0], device=key[1], compute_type=key[2])
                loaded = key
            if request.get("load"):  # only asked to be ready
                send(type="done")
                continue
            _transcribe(model, request, send)
        except Exception:  # noqa: BLE001 - reported to the parent, which retries
            send(type="error", detail=traceback.format_exc())


def _transcribe(model, request: dict, send) -> None:
    # Word alignment does not work on translated text: with it, the hallucination
    # filter threw away most of the sentences.
    words_wanted = request["task"] == "transcribe"
    segments, info = model.transcribe(
        request["audio"],
        task=request["task"],
        language=request["language"],
        beam_size=5,
        vad_filter=True,
        condition_on_previous_text=False,
        word_timestamps=words_wanted,
        hallucination_silence_threshold=2.0 if words_wanted else None,
        language_detection_segments=3,
    )
    send(type="info", language=info.language, duration=info.duration)
    for segment in segments:
        words = [
            {"start": float(w.start), "end": float(w.end), "text": w.word.strip()}
            for w in segment.words or []
        ]
        send(
            type="segment",
            start=float(segment.start),
            end=float(segment.end),
            text=segment.text.strip(),
            words=words,
        )
    send(type="done")


if __name__ == "__main__":
    main()
