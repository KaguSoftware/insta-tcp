"""Offline: yt-dlp, curl and Instagram are faked; ffmpeg runs on generated clips."""

import errno
import io
import json
import socket
import subprocess
import urllib.error
from pathlib import Path

import av
import pytest
from PIL import Image
from yt_dlp.utils import DownloadError

from app import download, ffmpeg
from app.engine import errors_map, links, thumbnail
from app.errors import AppError, Cancelled


def code_of(call, *args):
    with pytest.raises(AppError) as caught:
        call(*args)
    return caught.value.code


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("https://www.instagram.com/reel/Abc_-1/?igsh=x#y", "/reel/Abc_-1"),
        ("  http://instagram.com/reels/Abc/ ", "/reel/Abc"),
        ("m.instagram.com/p/Abc", "/p/Abc"),
        ("https://WWW.Instagram.com/some.user_1/reel/Abc", "/reel/Abc"),
        ("www.instagram.com/tv/Abc", "/tv/Abc"),
        ("https://www.instagram.com/share/reel/BAx9", "/share/reel/BAx9"),
        ("https://www.instagram.com/share/BAx9/", "/share/BAx9"),
    ],
)
def test_normalise(raw, expected):
    assert download.normalise_url(raw) == f"https://www.instagram.com{expected}"


@pytest.mark.parametrize(
    "raw",
    [
        "",
        "hello",
        "https://instagram.com.evil.com/p/Abc",
        "https://evilinstagram.com/p/Abc",
        "https://user@www.instagram.com/p/Abc",
        "https://www.instagram.com:443/p/Abc",
        "https://evil.com\\@www.instagram.com/p/Abc",
        "ftp://instagram.com/p/Abc",
        "https://[::1/p/Abc",
        "https://instagram.com/p/A bc",
    ],
)
def test_invalid(raw):
    assert code_of(download.normalise_url, raw) == "invalid_url"


@pytest.mark.parametrize(
    "path",
    ["", "someone", "stories/someone/123", "explore/tags/x", "reels", "reels/audio/123", "p",
     "share", "p/a%2F..", "stories/reel/123"],
)  # fmt: skip
def test_unsupported(path):
    url = f"https://www.instagram.com/{path}"
    assert code_of(download.normalise_url, url) == "unsupported_url"


@pytest.mark.parametrize(
    ("text", "code"),
    [
        ("Instagram sent an empty media response. --cookies", "private_or_removed"),
        ("This content is only available for registered users", "private_or_removed"),
        (
            "redirected to the login page. You have exceeded the rate-limit",
            "rate_limited",
        ),
        ("HTTP Error 429: Too Many Requests", "rate_limited"),
        ("C429x: There is no video in this post", "image_only"),
        ("Unable to download webpage: The read operation timed out", "network"),
        ("Failed to resolve 'www.instagram.com' (getaddrinfo failed)", "network"),
        ("Requested format is not available", "extractor_outdated"),
        ("Unable to extract shared data", "extractor_outdated"),
    ],
)
def test_error_mapping(text, code):
    assert errors_map.from_text(text).code == code


class Redirect:
    def __init__(self, location, status=301):
        self.status_code = status
        self.headers = {"location": location} if location else {}


def follow(monkeypatch, *hops):
    requested = []
    replies = iter(hops)

    def get(url, **options):
        assert options["allow_redirects"] is False
        requested.append(url)
        return next(replies)

    monkeypatch.setattr(links.requests, "get", get)
    return requested


def resolve():
    return links.resolve_share("https://www.instagram.com/share/x", lambda: None)


def test_share_link_resolves(monkeypatch):
    requested = follow(
        monkeypatch,
        Redirect("/share/reel/y"),
        Redirect("https://www.instagram.com/reel/Abc/?utm=1"),
    )
    assert resolve() == "https://www.instagram.com/reel/Abc"
    assert len(requested) == 2


@pytest.mark.parametrize(
    ("hop", "code"),
    [
        (Redirect("https://evil.com/p/Abc"), "unsupported_url"),
        (Redirect("/accounts/login/?next=x"), "rate_limited"),
        (Redirect("https://www.instagram.com/someone"), "unsupported_url"),
        (Redirect(None, 200), "private_or_removed"),
    ],
)
def test_share_link_refusals(monkeypatch, hop, code):
    requested = follow(monkeypatch, hop)
    assert code_of(resolve) == code
    assert len(requested) == 1


def test_thumbnail_hosts():
    assert thumbnail.allowed("https://scontent-x.cdninstagram.com/a.jpg")
    assert thumbnail.allowed("https://scontent.xx.fbcdn.net/a.jpg")
    for url in (
        "http://scontent.cdninstagram.com/a.jpg",
        "https://cdninstagram.com.evil.com/a.jpg",
        "https://evilfbcdn.net/a.jpg",
        "https://a@scontent.fbcdn.net/a.jpg",
    ):
        assert not thumbnail.allowed(url)


def make(path: Path, *inputs: str) -> Path:
    command = ["ffmpeg", "-v", "error", "-y"]
    for source in inputs:
        command += ["-f", "lavfi", "-i", source]
    subprocess.run([*command, "-t", "0.3", str(path)], check=True, timeout=30)
    return path


TONE = "sine=frequency=440"
PICTURE = "color=c=red:s=64x64:r=10"


@pytest.fixture(scope="module")
def clips(tmp_path_factory):
    folder = tmp_path_factory.mktemp("clips")
    return {
        "sound": make(folder / "sound.mp4", PICTURE, TONE),
        "silent": make(folder / "silent.mp4", PICTURE),
    }


def fake_ydl(monkeypatch, clips, post, hook_calls=1):
    class FakeYDL:
        def __init__(self, options):
            assert (
                options["cachedir"] is False and options["format"] == "bestaudio/best"
            )
            self.options = options
            self.params = dict(options)
            self.count = 0

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

        def extract_info(self, url, download, process):
            if isinstance(post, Exception):
                raise post
            return post

        def process_ie_result(self, entry, download, extra_info):
            self.count += 1
            target = Path(self.options["outtmpl"]).parent / f"source-{self.count}.mp4"
            for _ in range(hook_calls):
                for hook in self.options["progress_hooks"]:
                    hook(
                        {
                            "status": "downloading",
                            "downloaded_bytes": 1,
                            "total_bytes": 2,
                        }
                    )
            target.write_bytes(clips[entry["clip"]].read_bytes())
            return {"requested_downloads": [{"filepath": str(target)}]}

    monkeypatch.setattr(download, "YoutubeDL", FakeYDL)
    monkeypatch.setattr(download.thumbnail, "save", lambda url, target: None)


def entry(source_id, clip):
    return {"id": source_id, "clip": clip, "formats": [{}] if clip else []}


def fetch(tmp_path, seen=None, cancelled=lambda: False):
    report = (seen if seen is not None else []).append
    return download.fetch("instagram.com/p/Abc", tmp_path / "job", report, cancelled)


def test_carousel_keeps_only_videos_with_sound(monkeypatch, clips, tmp_path):
    post = {
        "_type": "playlist",
        "id": "Abc",
        "channel": "cook",
        "description": "\n  " + "Tomatoes " * 20 + "\nsecond line",
        "entries": [entry("a", "sound"), entry("b", None), entry("c", "silent"),
                    entry("d", "sound")],
    }  # fmt: skip
    fake_ydl(monkeypatch, clips, post)
    seen = []
    items = fetch(tmp_path, seen)
    assert [(i.source_id, i.index, i.count) for i in items] == [
        ("a", 1, 2),
        ("d", 2, 2),
    ]
    assert len(items[0].title) <= 80 and items[0].title.startswith("Tomatoes")
    assert items[0].author == "cook" and 0.2 < items[0].duration < 0.6
    assert sorted(p.name for p in (tmp_path / "job").iterdir()) == [
        "audio-1.m4a",
        "audio-3.m4a",
        "entry-1.json",
        "entry-3.json",
    ]
    assert seen[-1] == 1.0


@pytest.mark.parametrize(
    ("clip", "code"), [(None, "image_only"), ("silent", "no_audio")]
)
def test_nothing_to_hear(monkeypatch, clips, tmp_path, clip, code):
    fake_ydl(monkeypatch, clips, entry("a", clip))
    assert code_of(fetch, tmp_path) == code
    assert not list((tmp_path / "job").iterdir())


def test_extractor_errors_are_translated(monkeypatch, clips, tmp_path):
    fake_ydl(
        monkeypatch, clips, DownloadError("Instagram sent an empty media response")
    )
    assert code_of(fetch, tmp_path) == "private_or_removed"


def test_cancel_from_progress_hook(monkeypatch, clips, tmp_path):
    fake_ydl(monkeypatch, clips, entry("a", "sound"))
    seen = []
    with pytest.raises(Cancelled):
        fetch(tmp_path, seen, cancelled=lambda: len(seen) > 0 and seen[-1] is None)


@pytest.mark.parametrize(
    ("name", "inputs", "suffix", "has_thumbnail"),
    [
        ("clip.mp4", (PICTURE, TONE), ".m4a", True),
        ("voice.wav", (TONE,), ".wav", False),
        ("voice.mp3", (TONE,), ".mp3", False),
        ("voice.aiff", (TONE,), ".m4a", False),
    ],
)
def test_upload(tmp_path, name, inputs, suffix, has_thumbnail):
    source = make(tmp_path / name, *inputs)
    item = download.probe_upload(source, f"C:\\holiday\\{name}")
    assert item.title == name and item.audio_path.suffix == suffix
    assert item.audio_path.is_file() and item.duration > 0.2
    assert bool(item.thumbnail_path) is has_thumbnail


def test_upload_without_audio_or_not_media(clips, tmp_path):
    junk = tmp_path / "junk.mp4"
    junk.write_bytes(b"junk" * 100)
    # A playlist could point ffmpeg at other files.
    playlist = tmp_path / "list.mp4"
    make(tmp_path / "other.ts", TONE)
    playlist.write_text("#EXTM3U\n#EXTINF:1,\nother.ts\n#EXT-X-ENDLIST\n")
    for path in (junk, playlist, clips["silent"]):
        assert code_of(download.probe_upload, path, path.name) == "unsupported_file"


@pytest.mark.parametrize(
    ("exc", "code"),
    [
        (OSError(28, "No space left on device"), "internal"),
        (PermissionError(13, "Permission denied"), "internal"),
        (FileNotFoundError(2, "ffmpeg"), "internal"),
        (ffmpeg.FfmpegError("ffmpeg exited with 1"), "internal"),
        (DownloadError("unable to write data: [Errno 28] No space left"), "internal"),
        (ConnectionResetError(), "network"),
        (TimeoutError(), "network"),
        (socket.gaierror(11001, "getaddrinfo failed"), "network"),
        (OSError(errno.ENETUNREACH, "unreachable"), "network"),
        (urllib.error.URLError("no route"), "network"),
        (DownloadError("Unable to connect"), "network"),
    ],
)
def test_local_and_network_failures(exc, code):
    assert errors_map.from_exception(exc).code == code


def test_converted_audio_keeps_surround_and_timing(tmp_path):
    source = tmp_path / "six.mkv"
    command = ["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", TONE, "-t", "2"]
    subprocess.run([*command, "-ac", "6", "-c:a", "ac3", str(source)], check=True)
    target = tmp_path / "six.m4a"
    ffmpeg.extract_audio(source, target, copy=False)
    with av.open(str(target)) as result:
        assert result.streams.audio[0].codec_context.channels == 6
        # No leftover encoder warm-up, which would shift every word by 23 ms.
        assert result.duration / av.time_base == pytest.approx(2.0, abs=0.01)


def test_damaged_audio_still_converts(tmp_path):
    source = make(tmp_path / "bad.ac3", TONE)
    data = bytearray(source.read_bytes())
    data[len(data) // 3 : len(data) // 3 + 600] = b"Z" * 600
    source.write_bytes(data)
    item = download.probe_upload(source, "bad.ac3")
    assert item.audio_path.suffix == ".m4a" and item.audio_path.stat().st_size


@pytest.mark.parametrize(("turn", "portrait"), [("0", False), ("90", True)])
def test_thumbnail_is_upright_and_sized(tmp_path, turn, portrait):
    flat = make(tmp_path / "flat.mp4", "testsrc=s=1280x720:r=10", TONE)
    clip = tmp_path / "turned.mp4"
    command = ["ffmpeg", "-v", "error", "-y", "-display_rotation", turn, "-i"]
    subprocess.run([*command, str(flat), "-c", "copy", str(clip)], check=True)
    item = download.probe_upload(clip, "turned.mp4")
    with av.open(str(item.thumbnail_path)) as image:
        codec = image.streams.video[0].codec_context
        assert (codec.width, codec.height) == ((720, 1280) if portrait else (720, 406))


class Reply:
    def __init__(self, status=200, body=b"\xff\xd8\xffpicture"):
        self.status_code = status
        self.body = body

    def iter_content(self):
        yield self.body[:3]
        yield self.body[3:]

    def close(self):
        pass


def cdn(name):
    return f"https://scontent.cdninstagram.com/{name}.jpg"


def picture(name):
    # Instagram lists the sizes smallest first and leaves width and height out.
    return {
        "id": name,
        "formats": [],
        "thumbnails": [{"url": cdn("small")}, {"url": cdn(name)}],
    }


def serve(monkeypatch, *failures):
    """Answer picture requests with the body named after the file, after failures."""
    requested = []
    queue = list(failures)

    def get(url, **options):
        assert options["allow_redirects"] is False and options["stream"] is True
        requested.append(url)
        if queue:
            failure = queue.pop(0)
            if isinstance(failure, Exception):
                raise failure
            if failure:
                return failure
        return Reply(body=b"\xff\xd8\xff" + url.rsplit("/", 1)[1].encode())

    monkeypatch.setattr(download.thumbnail.requests, "get", get)
    monkeypatch.setattr(download, "RETRY_PAUSE", 0)
    return requested


def post(*entries):
    return {
        "_type": "playlist",
        "id": "Abc",
        "channel": "news",
        "description": "Big news",
        "entries": list(entries),
    }


def picture_fetch(monkeypatch, clips, content):
    save = download.thumbnail.save
    fake_ydl(monkeypatch, clips, content)
    monkeypatch.setattr(download.thumbnail, "save", save)


def names(folder):
    return sorted(p.name for p in folder.iterdir())


def test_pictures_become_slides(monkeypatch, clips, tmp_path):
    picture_fetch(monkeypatch, clips, post(picture("a"), picture("b"), picture("c")))
    requested = serve(monkeypatch)
    seen = []
    [item] = fetch(tmp_path, seen)
    assert requested == [cdn("a"), cdn("b"), cdn("c")]
    assert [p.name for p in item.slides] == [
        "slide-1.jpg",
        "slide-2.jpg",
        "slide-3.jpg",
    ]
    assert item.slides[1].read_bytes() == b"\xff\xd8\xffb.jpg"
    assert (item.audio_path, item.duration, item.index, item.count) == (
        None,
        None,
        1,
        1,
    )
    assert (item.title, item.author, item.caption) == ("Big news", "news", "Big news")
    assert item.thumbnail_path == item.slides[0]
    assert seen == [None, 1 / 3, 2 / 3, 1.0, 1.0]
    assert names(tmp_path / "job") == ["slide-1.jpg", "slide-2.jpg", "slide-3.jpg"]


def test_single_picture_post(monkeypatch, clips, tmp_path):
    picture_fetch(monkeypatch, clips, picture("a") | {"description": "One"})
    serve(monkeypatch)
    [item] = fetch(tmp_path)
    assert (item.title, len(item.slides)) == ("One", 1)


def test_slides_come_first_and_silent_videos_are_slides(monkeypatch, clips, tmp_path):
    silent = entry("s", "silent") | {"thumbnails": [{"url": cdn("cover")}]}
    content = post(entry("v", "sound"), picture("a"), silent, picture("b"))
    picture_fetch(monkeypatch, clips, content)
    serve(monkeypatch)
    slides, video = fetch(tmp_path)
    assert [p.read_bytes()[3:] for p in slides.slides] == [
        b"a.jpg",
        b"cover.jpg",
        b"b.jpg",
    ]
    assert [(i.index, i.count) for i in (slides, video)] == [(1, 2), (2, 2)]
    assert video.source_id == "v" and video.audio_path.is_file() and not video.slides


@pytest.mark.parametrize(
    "failure",
    [download.requests.RequestsError("reset"), Reply(status=503)],
)
def test_a_picture_is_tried_again(monkeypatch, clips, tmp_path, failure):
    picture_fetch(monkeypatch, clips, post(picture("a"), picture("b")))
    requested = serve(monkeypatch, None, failure, failure)
    [item] = fetch(tmp_path)
    assert len(item.slides) == 2 and requested.count(cdn("b")) == 3


@pytest.mark.parametrize(
    ("failure", "code"),
    [
        (download.requests.RequestsError("reset"), "network"),
        (Reply(status=429), "rate_limited"),
        (Reply(status=503), "network"),
        (Reply(status=403), "extractor_outdated"),
        (Reply(body=b"<html>"), "internal"),
    ],
)
def test_a_picture_that_cannot_be_had_fails_the_post(
    monkeypatch, clips, tmp_path, failure, code
):
    picture_fetch(monkeypatch, clips, post(picture("a"), picture("b")))
    serve(monkeypatch, None, failure, failure, failure)
    with pytest.raises(AppError) as caught:
        fetch(tmp_path)
    assert caught.value.code == code and "Picture 2" in caught.value.message
    assert not list((tmp_path / "job").iterdir())


def test_pictures_only_from_instagrams_hosts(monkeypatch, clips, tmp_path):
    other = picture("a") | {"thumbnails": [{"url": "https://evil.com/a.jpg"}]}
    picture_fetch(monkeypatch, clips, post(picture("b"), other))
    requested = serve(monkeypatch)
    assert code_of(fetch, tmp_path) == "extractor_outdated"
    assert requested == [cdn("b")]


def test_slide_size_limit(monkeypatch, clips, tmp_path):
    big = Reply(body=b"\xff\xd8\xff" + bytes(6 * 1024 * 1024))
    picture_fetch(monkeypatch, clips, post(picture("a")))
    serve(monkeypatch, big)
    assert fetch(tmp_path)[0].slides[0].stat().st_size > 6 * 1024 * 1024
    monkeypatch.setattr(download.thumbnail, "MAX_SLIDE_BYTES", 10)
    serve(monkeypatch, big, big, big)
    assert code_of(fetch, tmp_path) == "extractor_outdated"


def test_cancel_between_pictures(monkeypatch, clips, tmp_path):
    picture_fetch(monkeypatch, clips, post(picture("a"), picture("b"), picture("c")))
    requested = serve(monkeypatch)
    seen = []
    with pytest.raises(Cancelled):
        fetch(tmp_path, seen, cancelled=lambda: len(seen) > 1)
    assert requested == [cdn("a")]
    assert not list((tmp_path / "job").iterdir())


def test_nothing_usable(monkeypatch, clips, tmp_path):
    fake_ydl(monkeypatch, clips, {"id": "a", "formats": []})
    assert code_of(fetch, tmp_path) == "image_only"


@pytest.mark.parametrize(
    ("formats", "told"),
    [
        ([{"acodec": "none"}, {"acodec": "mp4a.40.5"}], 1),
        ([{}], 0),  # not known: a silent video looks like this
        ([{"acodec": "none"}], 0),
    ],
)
def test_sound_is_announced_before_the_download(
    monkeypatch, clips, tmp_path, formats, told
):
    video = {"id": "a", "clip": "sound", "formats": formats}
    post = {"_type": "playlist", "id": "Abc", "entries": [video, {**video, "id": "b"}]}
    fake_ydl(monkeypatch, clips, post)
    heard: list[list] = []
    job = tmp_path / "job"
    download.fetch(
        "instagram.com/p/Abc",
        job,
        lambda _: None,
        lambda: False,
        on_sound=lambda: heard.append(list(job.glob("audio-*"))),
    )
    assert heard == [[]] * told


@pytest.mark.parametrize(
    "raw",
    [
        "https://www.youtube.com/watch?v=jNQXAC9IVRw",
        "youtube.com/watch?list=PL1&v=jNQXAC9IVRw&t=42s",
        "http://m.youtube.com/watch?v=jNQXAC9IVRw#t=1",
        "https://music.youtube.com/watch?v=jNQXAC9IVRw&si=abc",
        "https://youtu.be/jNQXAC9IVRw?si=abc&t=3",
        "https://WWW.YouTube.com/shorts/jNQXAC9IVRw/",
        "youtube.com/live/jNQXAC9IVRw?feature=share",
        "https://www.youtube.com/embed/jNQXAC9IVRw?start=2",
    ],
)
def test_normalise_youtube(raw):
    url = "https://www.youtube.com/watch?v=jNQXAC9IVRw"
    assert download.normalise_url(raw) == url


@pytest.mark.parametrize(
    "path",
    ["", "@someone", "channel/UC123", "c/name", "user/name", "playlist?list=PL1",
     "watch", "watch?list=PL1", "watch?v=short", "watch?v=jNQXAC9IVRwx",
     "watch?v=jNQXAC9IVRw&v=aaaaaaaaaaa", "results?search_query=x", "feed/trending",
     "shorts", "shorts/jNQXAC9IVRw/more", "embed/videoseries?list=PL1",
     "@someone/live"],
)  # fmt: skip
def test_unsupported_youtube(path):
    url = f"https://www.youtube.com/{path}"
    assert code_of(download.normalise_url, url) == "unsupported_url"


@pytest.mark.parametrize(
    "raw",
    [
        "https://youtube.com.evil.com/watch?v=jNQXAC9IVRw",
        "https://evilyoutube.com/watch?v=jNQXAC9IVRw",
        "https://youtube.com@evil.com/watch?v=jNQXAC9IVRw",
        "https://a@www.youtube.com/watch?v=jNQXAC9IVRw",
        "https://www.youtube.com:443/watch?v=jNQXAC9IVRw",
        "https://www.youtu.be.evil.com/jNQXAC9IVRw",
        "ftp://youtu.be/jNQXAC9IVRw",
    ],
)
def test_invalid_youtube(raw):
    assert code_of(download.normalise_url, raw) == "invalid_url"


@pytest.mark.parametrize(
    ("text", "code"),
    [
        ("Sign in to confirm you\u2019re not a bot. Use --cookies", "rate_limited"),
        ("Video unavailable. This content isn't available, try again later", "rate_limited"),
        ("Sign in to confirm your age. This video may be inappropriate", "private_or_removed"),
        ("Private video. Sign in if you've been granted access", "private_or_removed"),
        ("Video unavailable. This video has been removed by the uploader", "private_or_removed"),
        ("ERROR: [youtube] aaaaaaaaaaa: This video is unavailable", "private_or_removed"),
        ("The uploader has not made this video available in your country", "private_or_removed"),
        ("Join this channel to get access to members-only content", "private_or_removed"),
        ("This live event will begin in 3 hours.", "unsupported_url"),
        ("Premieres in 2 days", "unsupported_url"),
        ("Requested format is not available", "extractor_outdated"),
    ],
)  # fmt: skip
def test_youtube_error_mapping(text, code):
    error = errors_map.from_text(text, "YouTube")
    assert error.code == code
    assert "Instagram" not in error.message + error.hint


def test_youtube_pictures_are_allowed_from_one_host():
    assert thumbnail.allowed("https://i.ytimg.com/vi_webp/a/maxresdefault.webp")
    for url in (
        "http://i.ytimg.com/a.jpg",
        "https://evil.i.ytimg.com/a.jpg",
        "https://i.ytimg.com.evil.com/a.jpg",
        "https://i.ytimg.com:443/a.jpg",
    ):
        assert not thumbnail.allowed(url)


def test_a_webp_cover_is_saved_as_a_jpeg(monkeypatch, tmp_path):
    buffer = io.BytesIO()
    Image.new("RGB", (64, 36), "red").save(buffer, "WEBP")
    monkeypatch.setattr(
        thumbnail.requests, "get", lambda url, **kw: Reply(body=buffer.getvalue())
    )
    saved = thumbnail.save("https://i.ytimg.com/vi/a/hq.webp", tmp_path / "t.jpg")
    assert saved.read_bytes().startswith(b"\xff\xd8\xff")
    assert names(tmp_path) == ["t.jpg"]


def video_post(**extra):
    return {
        "id": "jNQXAC9IVRw",
        "title": "Me at the zoo",
        "channel": "jawed",
        "description": "All about\nelephants",
        "duration": 19,
        "live_status": "not_live",
        "clip": "sound",
        "formats": [{}],
        "thumbnails": [
            {"url": "https://i.ytimg.com/vi/a/default.jpg"},
            {"url": "https://evil.com/best.jpg"},
            {"url": "https://i.ytimg.com/vi/a/maxresdefault.jpg"},
        ],
    } | extra


def youtube(monkeypatch, clips, content):
    """Fake yt-dlp for a YouTube video; returns the options it was given."""
    given: list[dict] = []
    fake_ydl(monkeypatch, clips, content)
    fake = download.YoutubeDL

    class Recorded(fake):
        def __init__(self, options):
            given.append(options)
            super().__init__(options | {"format": "bestaudio/best"})

    monkeypatch.setattr(download, "YoutubeDL", Recorded)
    return given


def test_youtube_video(monkeypatch, clips, tmp_path):
    monkeypatch.setenv("INSA_NODE", "C:/app/insa-url.exe")
    given = youtube(monkeypatch, clips, video_post())
    asked = []

    def save(url, target):
        asked.append(url.rsplit("/", 1)[1])
        return target if "default.jpg" == asked[-1] else None

    monkeypatch.setattr(download.thumbnail, "save", save)
    [item] = download.fetch(
        "youtu.be/jNQXAC9IVRw", tmp_path / "job", lambda _: None, lambda: False
    )
    assert (item.title, item.author, item.caption) == (
        "Me at the zoo",
        "jawed",
        "All about\nelephants",
    )
    assert item.source_id == "jNQXAC9IVRw" and item.entry_path is None
    # Best first, past what is missing, and never from another host.
    assert asked == ["maxresdefault.jpg", "default.jpg"]
    [options] = given
    assert options["format"].startswith("bestaudio[ext=m4a]/")
    assert options["js_runtimes"] == {"node": {"path": "C:/app/insa-url.exe"}}
    assert options["remote_components"] == [] and options["noplaylist"] is True
    assert options["allowed_extractors"] == ["^Instagram$", "^Youtube$"]
    assert options["ignore_no_formats_error"] is False


@pytest.mark.parametrize(
    ("content", "code"),
    [
        (video_post(live_status="is_live"), "unsupported_url"),
        (video_post(live_status="is_upcoming"), "unsupported_url"),
        (video_post(live_status="post_live"), "unsupported_url"),
        (video_post(duration=4 * 3600 + 1), "too_long"),
        ({"_type": "url", "url": "trailer"}, "private_or_removed"),
        (DownloadError("Sign in to confirm you're not a bot"), "rate_limited"),
    ],
)
def test_youtube_refused_before_downloading(
    monkeypatch, clips, tmp_path, content, code
):
    youtube(monkeypatch, clips, content)
    monkeypatch.setattr(
        download, "_process", lambda *a: pytest.fail("it started to download")
    )
    with pytest.raises(AppError) as caught:
        download.fetch("youtu.be/jNQXAC9IVRw", tmp_path, lambda _: None, lambda: False)
    assert caught.value.code == code and "Instagram" not in caught.value.message
    with pytest.raises(AppError) as caught:
        download.fetch_video(
            "youtu.be/jNQXAC9IVRw", tmp_path, None, None, lambda _: None, lambda: False
        )
    assert caught.value.code == code


def pictures_of(tmp_path, item_index=None, source_id=None):
    return download.fetch_video(
        "instagram.com/p/Abc",
        tmp_path,
        item_index,
        source_id,
        lambda _: None,
        lambda: False,
    )


class VideoYDL:
    """For fetch_video: fails on addresses marked old, records what it was asked."""

    asked: list
    post: dict
    options: dict

    def __init__(self, options):
        type(self).options = options
        self.params = dict(options)

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def extract_info(self, url, download, process):
        self.asked.append("asked")
        return self.post

    def process_ie_result(self, entry, download, extra_info):
        self.asked.append(entry["id"])
        if entry.get("old"):
            raise DownloadError("HTTP Error 403")
        target = Path(self.options["outtmpl"]).parent / "video-1.mp4"
        target.write_bytes(entry["id"].encode())
        return {"requested_downloads": [{"filepath": str(target)}]}


def video_ydl(monkeypatch, content):
    VideoYDL.asked, VideoYDL.post = [], content
    monkeypatch.setattr(download, "YoutubeDL", VideoYDL)
    return VideoYDL


CAROUSEL = {
    "_type": "playlist",
    "id": "Abc",
    "entries": [
        {"id": "pic", "formats": []},
        {"id": "one", "formats": [{}]},
        {"id": "two", "formats": [{}]},
    ],
}


@pytest.mark.parametrize(
    ("item_index", "source_id", "expected"),
    [(3, "one", b"one"), (2, None, b"one"), (3, None, b"two")],
)
def test_video_of_a_carousel(monkeypatch, tmp_path, item_index, source_id, expected):
    ydl = video_ydl(monkeypatch, CAROUSEL)
    assert pictures_of(tmp_path, item_index, source_id).read_bytes() == expected
    assert ydl.options["format"] == "bv/b" and "res:720" in ydl.options["format_sort"]


def test_video_that_left_the_post(monkeypatch, tmp_path):
    video_ydl(monkeypatch, CAROUSEL)
    assert code_of(pictures_of, tmp_path, 2, "gone") == "private_or_removed"


@pytest.mark.parametrize(
    ("saved", "asked"),
    [
        ({"id": "one", "formats": [{}]}, ["one"]),
        ({"id": "one", "formats": [{}], "old": True}, ["one", "asked", "one"]),
        ({"id": "other", "formats": [{}]}, ["asked", "one"]),
    ],
)
def test_saved_addresses_spare_asking_again(monkeypatch, tmp_path, saved, asked):
    (tmp_path / "entry-1.json").write_text(json.dumps(saved), encoding="utf-8")
    ydl = video_ydl(monkeypatch, CAROUSEL)
    assert pictures_of(tmp_path, 2, "one").read_bytes() == b"one"
    assert ydl.asked == asked
    assert names(tmp_path) == ["video-1.mp4"]
