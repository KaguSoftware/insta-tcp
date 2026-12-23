"""Turn a downloaded or uploaded file into something a browser <audio> can play."""

import shutil
from pathlib import Path

from .. import ffmpeg

# suffix -> (ffprobe format name it must contain, codecs browsers play inside it)
PLAYABLE = {
    ".mp3": ("mp3", {"mp3"}),
    ".wav": ("wav", {"pcm_s16le", "pcm_u8", "pcm_f32le"}),
    ".flac": ("flac", {"flac"}),
    ".ogg": ("ogg", {"vorbis", "opus"}),
    ".webm": ("webm", {"vorbis", "opus"}),
}


def make_playable(source: Path, probe: ffmpeg.Probe, stem: Path) -> Path:
    """Write <stem>.<ext> from source, converting only as much as needed."""
    if not probe.has_video:
        for suffix, (container, codecs) in PLAYABLE.items():
            if container in probe.format.split(",") and probe.audio_codec in codecs:
                target = stem.with_suffix(suffix)
                if target != source:
                    shutil.copyfile(source, target)
                return target
    target = stem.with_suffix(".m4a")
    if target == source:
        target = stem.with_name(f"{stem.name}-playback.m4a")
    codec = (
        ["-c:a", "copy"]
        if probe.audio_codec == "aac"
        else ["-c:a", "aac", "-b:a", "128k"]
    )
    ffmpeg.convert(
        source, target, "-map", "0:a:0", "-vn", *codec, "-movflags", "+faststart"
    )
    return target
