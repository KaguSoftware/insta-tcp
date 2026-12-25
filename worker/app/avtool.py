"""Probe and convert media with the FFmpeg libraries inside PyAV.

Runs as a process of its own (`python -m app.avtool`), so a crash on a damaged file
or a conversion that never ends cannot take the worker with it.
"""

import json
import struct
import sys
from fractions import Fraction
from pathlib import Path

import av

# Only real media containers: playlist formats (HLS, concat) would let an
# uploaded file make FFmpeg read other files or the network.
INPUT_GUARD = {
    "protocol_whitelist": "file",
    "format_whitelist": (
        "mov,matroska,webm,mp3,wav,w64,ogg,flac,aac,ac3,eac3,avi,mpegts,mpeg,asf,flv,"
        "aiff,amr,caf,image2,jpeg_pipe,png_pipe,webp_pipe,gif"
    ),
}
AAC_RATES = {8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000, 88200, 96000}
AAC_LAYOUTS = {"mono", "stereo", "3.0", "4.0", "5.0", "5.1", "5.1(side)", "7.1"}
AAC_BITRATE = 128_000
MAX_SAMPLES = 2400  # beyond 40 minutes the looks are spread further apart
SMALL = 320  # the longer side of the grey copy that frames are compared by
CHANGED = 40  # grey levels a pixel must move by to count
SAME = 0.0008  # the share of such pixels under which two frames are alike


def _open(path: str):
    return av.open(path, "r", options=INPUT_GUARD, metadata_errors="replace")


def probe(path: str) -> dict:
    with _open(path) as source:
        audio = source.streams.audio[0] if source.streams.audio else None
        duration = source.duration
        return {
            "format": source.format.name,
            "duration": duration / av.time_base if duration is not None else None,
            "audio_codec": audio.codec_context.codec.canonical_name if audio else None,
            "video": any(map(_is_picture, source.streams.video)),
        }


def _is_picture(stream) -> bool:
    return not stream.disposition & av.stream.Disposition.attached_pic


def audio(source_path: str, target: str, mode: str) -> None:
    """Write the first audio track to an .m4a, as it is ("copy") or re-encoded."""
    with _open(source_path) as source:
        track = source.streams.audio[0]
        options = {"movflags": "+faststart"}
        with av.open(target, "w", format="ipod", options=options) as out:
            if mode == "copy":
                _copy(source, track, out)
            else:
                _encode(source, track, out)


def _copy(source, track, out) -> None:
    stream = out.add_stream_from_template(track)
    shift = track.start_time or 0
    for packet in source.demux(track):
        if packet.dts is None:  # the empty packet that ends a stream
            continue
        packet.dts -= shift
        if packet.pts is not None:
            packet.pts -= shift
        packet.stream = stream
        out.mux(packet)


def _decoded(source, stream):
    """Frames of one stream, skipping damaged packets as the ffmpeg program does."""
    for packet in source.demux(stream):
        try:
            yield from packet.decode()
        except av.error.FFmpegError:  # codecs report bad data in several ways
            continue


def _encode(source, track, out) -> None:
    rate = track.codec_context.sample_rate
    rate = rate if rate in AAC_RATES else 48000
    layout = _aac_layout(track.codec_context)
    stream = out.add_stream("aac", rate=rate)
    stream.bit_rate = AAC_BITRATE
    stream.layout = layout
    resampler = av.AudioResampler(format="fltp", layout=layout, rate=rate)

    samples = 0

    def write(frame) -> None:
        nonlocal samples
        for piece in resampler.resample(frame):
            # Counted here: gaps in the source must not stop the encoder. Starting at
            # zero also makes the file tell players to skip the encoder's warm-up.
            piece.pts, piece.time_base = samples, Fraction(1, rate)
            samples += piece.samples
            out.mux(stream.encode(piece))

    wrote = False
    for frame in _decoded(source, track):
        wrote = True
        write(frame)
    if not wrote:
        raise ValueError("no audio could be decoded")
    write(None)
    out.mux(stream.encode(None))


def _aac_layout(codec) -> str:
    """The source's own channel layout where AAC has it, otherwise stereo."""
    name = codec.layout.name
    if name in AAC_LAYOUTS:
        return name
    return "mono" if codec.channels == 1 else "stereo"


def picture(source_path: str, target: str, seek: str, max_width: str) -> None:
    """Save one upright video frame, or an image of any kind, as a JPEG."""
    with _open(source_path) as source:
        stream = next(s for s in source.streams.video if _is_picture(s))
        if float(seek):
            source.seek(int(float(seek) * av.time_base))
        frame = next(_decoded(source, stream), None)
        if frame is None:
            raise ValueError("no picture could be decoded")
        frame = _upright(frame)
    Path(target).write_bytes(_jpeg(frame, int(max_width)))


def _jpeg(frame, max_width: int) -> bytes:
    width, height = frame.width, frame.height
    if max_width and width > max_width:
        width, height = max_width, height * max_width / width
    encoder = av.CodecContext.create("mjpeg", "w")
    encoder.width, encoder.height = _even(width), _even(height)
    encoder.pix_fmt = "yuvj420p"
    encoder.time_base = Fraction(1, 25)
    encoder.options = {"qmin": "2", "qmax": "5"}
    small = frame.reformat(encoder.width, encoder.height, "yuvj420p")
    small.pts = None
    packets = encoder.encode(small) + encoder.encode(None)
    return b"".join(bytes(p) for p in packets)


def frames(source_path: str, max_width: str) -> None:
    """Write one record about every second to stdout (see ffmpeg.frames).

    A frame that looks like the last one sent goes as an empty record.
    """
    out = sys.stdout.buffer
    with _open(source_path) as source:
        stream = next(s for s in source.streams.video if _is_picture(s))
        stream.thread_type = "AUTO"
        duration = source.duration / av.time_base if source.duration else 0.0
        step = max(1.0, duration / MAX_SAMPLES)
        start, last, due = None, None, 0.0
        for number, frame in enumerate(_decoded(source, stream)):
            time = frame.time
            if time is None:
                time = number / float(stream.average_rate or 25)
            start = time if start is None else start
            time -= start
            if time < due - 0.001:
                continue
            due = (int(time / step + 0.001) + 1) * step
            small = _grey(frame)
            if last is not None and _alike(small, last):
                data = b""
            else:
                last = small
                data = _jpeg(_upright(frame), int(max_width))
            out.write(struct.pack("<ddI", time, duration, len(data)) + data)
            out.flush()
        if start is None:
            raise ValueError("no picture could be decoded")


def _grey(frame):
    scale = SMALL / max(frame.width, frame.height)
    size = _even(frame.width * scale), _even(frame.height * scale)
    return frame.reformat(*size, "gray").to_ndarray().astype("int16")


def _alike(one, other) -> bool:
    return one.shape == other.shape and (abs(one - other) > CHANGED).mean() < SAME


def _even(value: float) -> int:
    return max(2, int(value / 2 + 0.5) * 2)  # halves go up, as in FFmpeg


def _upright(frame):
    """Apply a phone video's rotation flag, which decoding alone leaves to us."""
    turn = round(-getattr(frame, "rotation", 0) / 90) % 4
    if not turn:
        return frame
    steps = {
        1: [("transpose", "clock")],
        2: [("hflip", None), ("vflip", None)],
        3: [("transpose", "cclock")],
    }[turn]
    graph = av.filter.Graph()
    head = graph.add_buffer(
        width=frame.width,
        height=frame.height,
        format=frame.format.name,
        time_base=Fraction(1, 25),
    )
    last = head
    for name, args in steps:
        node = graph.add(name, args)
        last.link_to(node)
        last = node
    sink = graph.add("buffersink")
    last.link_to(sink)
    graph.configure()
    frame.pts = 0
    head.push(frame)
    return sink.pull()


def main(argv: list[str]) -> int:
    command, *args = argv
    try:
        if command == "probe":
            json.dump(probe(*args), sys.stdout)
        else:
            {"audio": audio, "picture": picture, "frames": frames}[command](*args)
    except (av.error.FFmpegError, ValueError, StopIteration) as exc:
        print(f"{type(exc).__name__}: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
