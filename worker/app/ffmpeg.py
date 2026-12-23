"""The little we need from ffmpeg and ffprobe."""

import json
import logging
import subprocess
from dataclasses import dataclass
from pathlib import Path

# Only real media containers: playlist formats (HLS, concat) would let an
# uploaded file make ffmpeg read other files or the network.
INPUT_GUARD = [
    "-protocol_whitelist",
    "file",
    "-format_whitelist",
    (
        "mov,matroska,webm,mp3,wav,w64,ogg,flac,aac,ac3,eac3,avi,mpegts,mpeg,asf,flv,"
        "aiff,amr,caf,image2,jpeg_pipe,png_pipe,webp_pipe,gif"
    ),
]

log = logging.getLogger(__name__)


class FfmpegError(Exception):
    pass


@dataclass
class Probe:
    format: str
    duration: float | None
    audio_codec: str | None
    has_video: bool  # moving pictures, not cover art or a still image


def _run(command: list[str], timeout: float) -> str:
    try:
        done = subprocess.run(
            command,
            capture_output=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            check=False,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except subprocess.TimeoutExpired as exc:
        raise FfmpegError(f"{command[0]} timed out") from exc
    if done.returncode:
        log.warning("%s failed: %s", command[0], done.stderr.strip()[-500:])
        raise FfmpegError(f"{command[0]} exited with {done.returncode}")
    return done.stdout


def probe(path: Path) -> Probe:
    out = _run(
        ["ffprobe", "-v", "error", *INPUT_GUARD, "-show_format", "-show_streams"]
        + ["-of", "json", str(path)],
        timeout=60,
    )
    data = json.loads(out)
    streams = data.get("streams", [])
    container = data.get("format", {})
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
    still = container.get("format_name", "").startswith(("image2", "gif")) or (
        container.get("format_name", "").endswith("_pipe")
    )
    video = any(
        s.get("codec_type") == "video"
        and not s.get("disposition", {}).get("attached_pic")
        for s in streams
    )
    try:
        duration = float(container["duration"])
    except (KeyError, ValueError):
        duration = None
    return Probe(
        format=container.get("format_name", ""),
        duration=duration,
        audio_codec=audio.get("codec_name") if audio else None,
        has_video=video and not still,
    )


def convert(source: Path, target: Path, *options: str, seek: float = 0.0) -> None:
    seeking = ["-ss", f"{seek:.2f}"] if seek else []
    _run(
        [
            "ffmpeg",
            "-nostdin",
            "-v",
            "error",
            "-y",
            *seeking,
            *INPUT_GUARD,
            "-i",
            str(source),
        ]
        + [*options, str(target)],
        timeout=3600,
    )
