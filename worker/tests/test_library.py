"""Marks, several at once, the new filters, text of several and highlights."""

import io
import json
import time
import zipfile

import pytest

from app import library as library_module
from app.export import clean_name, unique_name
from app.schemas import Segment

GONE = "f" * 32


def mark(client, job_id, **body):
    return client.patch(f"/api/jobs/{job_id}", json=body)


def batch(client, ids, action, status=200, **body):
    response = client.post(
        "/api/jobs/batch", json={"ids": ids, "action": action, **body}
    )
    assert response.status_code == status, response.text
    return response.json()


def folder(client, name, parent=None):
    body = {"name": name, "parentId": parent}
    return client.post("/api/folders", json=body).json()["id"]


def put(client, job_id, folder_id):
    client.put(f"/api/jobs/{job_id}/folder", json={"folderId": folder_id})


def found(client, query):
    body = client.get(f"/api/jobs?{query}").json()
    assert body["total"] == len(body["jobs"])
    return {job["id"] for job in body["jobs"]}


@pytest.fixture
def done(api):
    def done(name="abc"):
        job_id = api.add(name)
        api.until(job_id)
        # Its text on screen is read next, which changes the job once more.
        api.until(job_id, "screen", "done")
        return job_id

    return done


@pytest.fixture
def sent(client, monkeypatch):
    """Events as they reach the clients, so held ones are seen only when let go."""
    events = []

    def send(message):
        if message:
            kind, data = message.strip().split("\n")
            events.append((kind[len("event: ") :], json.loads(data[len("data: ") :])))

    monkeypatch.setattr(client.app.state.hub, "_send", send)
    return events


# Marks


def test_marking_keeps_updated_at(client, api, done, sent):
    job_id = done()
    before = api.job(job_id)
    sent.clear()
    job = mark(client, job_id, pinned=True, used=True, note="Zeytin\nağacı").json()
    assert job["pinnedAt"] and job["usedAt"] and job["note"] == "Zeytin\nağacı"
    assert job["updatedAt"] == before["updatedAt"]
    assert sent == [("job", job)]
    again = mark(client, job_id, pinned=True, used=True).json()
    assert (again["pinnedAt"], again["usedAt"]) == (job["pinnedAt"], job["usedAt"])
    assert found(client, "q=agaci") == {job_id}
    cleared = mark(client, job_id, pinned=False, note="  \n ").json()
    assert cleared["pinnedAt"] is None and cleared["note"] is None
    assert cleared["usedAt"] == job["usedAt"]
    assert found(client, "q=agaci") == set()


def test_marking_refuses_what_it_cannot_do(client, done):
    job_id = done()
    for body in ({"pinned": None}, {"used": None}, {"note": "x" * 5001}):
        assert mark(client, job_id, **body).status_code == 400
    assert mark(client, GONE, pinned=True).status_code == 404
    client.delete(f"/api/jobs/{job_id}")
    assert mark(client, job_id, pinned=True).status_code == 404


def test_a_retry_keeps_marks_notes_and_highlights(client, api, engine):
    engine.fail = RuntimeError("no")
    job_id = api.add()
    api.until(job_id, value="error")
    mark(client, job_id, pinned=True, note="keep me")
    client.app.state.queue.db.replace_segments(
        job_id, "original", [Segment(id=0, start=0, end=1, text="kept words")]
    )
    highlight = add_highlight(client, job_id, text="kept", end=4).json()
    engine.fail = None
    client.post(f"/api/jobs/{job_id}/retry")
    job = api.until(job_id)
    assert job["note"] == "keep me" and job["pinnedAt"]
    assert (
        client.get("/api/highlights").json()["highlights"][0]["id"] == highlight["id"]
    )


# Filters


def test_filters(client, done):
    top = folder(client, "top")
    middle = folder(client, "middle", top)
    low = folder(client, "low", middle)
    a, b, c = done("a"), done("b"), done("c")
    put(client, a, top)
    put(client, b, low)
    mark(client, a, used=True)
    mark(client, b, pinned=True)
    assert found(client, f"folder={top}") == {a}
    assert found(client, f"folder={top}&inside=1") == {a, b}
    assert found(client, f"folder={middle}&inside=1") == {b}
    assert found(client, "folder=none") == {c}
    assert found(client, "used=1") == {a}
    assert found(client, "used=0") == {b, c}
    assert found(client, "pinned=1") == {b}
    assert found(client, f"folder={top}&inside=1&used=0&pinned=1&q=merhaba") == {b}
    assert client.get("/api/jobs?used=2").status_code == 400
    stats = client.get("/api/stats").json()
    assert stats["unsorted"] == 1 and stats["folders"] == {top: 1, low: 1}
    client.delete(f"/api/jobs/{c}")
    assert client.get("/api/stats").json()["unsorted"] == 0


def test_filtered_lists_stay_on_indexes(client):
    db = client.app.state.queue.db
    seen: list[str] = []
    db.conn.set_trace_callback(seen.append)
    for folder_id in (None, "none", "a" * 32):
        db.list_jobs("x", 50, 0, folder_id, inside=True, used=False)
    db.list_jobs("", 50, 0, pinned=True)
    db.stats()
    db.conn.set_trace_callback(None)
    for query in (q for q in seen if q.startswith("SELECT")):
        plan = [r["detail"] for r in db.conn.execute(f"EXPLAIN QUERY PLAN {query}")]
        assert "SCAN jobs" not in plan, query
        if "ORDER BY" in query and "folder_id = " not in query and "under" not in query:
            assert not any("B-TREE FOR ORDER BY" in line for line in plan), query


# Several at once


def test_several_are_sorted_and_marked(client, done, sent):
    a, b = done("a"), done("b")
    home = folder(client, "home")
    put(client, a, home)
    sent.clear()
    changed = batch(client, [a, GONE, b, b], "folder", folderId=home)["jobs"]
    assert [job["id"] for job in changed] == [b]
    assert [event for event, _ in sent] == ["job"]
    changed = batch(client, [a, b], "used", used=True)["jobs"]
    assert [job["id"] for job in changed] == [a, b]
    assert all(job["usedAt"] for job in changed)
    assert batch(client, [a, b], "used", used=True)["jobs"] == []
    assert len(batch(client, [a, b], "folder", folderId=None)["jobs"]) == 2


def test_several_are_deleted_and_restored(client, api, done, sent):
    a, b = done("a"), done("b")
    sent.clear()
    assert batch(client, [a, GONE, b], "delete") == {"jobs": []}
    assert sent == [("removed", {"id": a}), ("removed", {"id": b})]
    assert found(client, "") == set()
    assert batch(client, [a], "delete") == {"jobs": []}
    assert [j["id"] for j in batch(client, [a, GONE, b], "restore")["jobs"]] == [a, b]
    assert found(client, "") == {a, b}


def test_jobs_past_the_undo_window_are_not_restored(client, done):
    a, b = done("a"), done("b")
    batch(client, [a, b], "delete")
    db = client.app.state.queue.db
    with db.tx() as conn:
        conn.execute(
            "UPDATE jobs SET deleted_at = ? WHERE id = ?", [time.time() - 60, a]
        )
    assert [j["id"] for j in batch(client, [a, b], "restore")["jobs"]] == [b]


def test_a_batch_refuses_what_it_cannot_do(client, done):
    job_id = done()
    batch(client, [job_id], "folder", 400)
    batch(client, [job_id], "used", 400)
    batch(client, [], "delete", 400)
    batch(client, [job_id], "folder", 404, folderId=GONE)
    batch(client, [GONE], "folder", 404, folderId=GONE)


def test_a_running_job_deleted_among_others_comes_back(client, api, engine, done):
    other = done("other")
    engine.block = True
    engine.started.clear()
    running = api.add("running")
    assert engine.started.wait(5)
    batch(client, [running, other], "delete")
    engine.block = False
    batch(client, [running, other], "restore")
    assert api.until(running)["status"] == "done"


def test_a_failed_batch_changes_nothing(client, api, engine, done, sent, monkeypatch):
    other = done("other")
    engine.block = True
    engine.started.clear()
    running = api.add("running")
    assert engine.started.wait(5)
    queue = client.app.state.queue
    token = queue.running
    stop = token.cancel
    delete = queue.delete

    def fail_on_the_last(job_id):
        if job_id == other:
            raise RuntimeError("disk full")
        delete(job_id)

    monkeypatch.setattr(queue, "delete", fail_on_the_last)
    sent.clear()
    with pytest.raises(RuntimeError):
        client.app.state.library.batch([running, other], "delete")
    assert sent == []
    assert token.cancel is stop and not stop.is_set()
    assert api.job(running)["status"] == "transcribing"
    engine.block = False
    assert api.until(running)["status"] == "done"


# New links and files into a folder


def test_new_jobs_go_into_the_folder_asked_for(client, api):
    home = folder(client, "home")
    url = "https://www.instagram.com/reel/a/"
    body = {"urls": [url], "folderId": home}
    assert client.post("/api/jobs", json=body).json()["created"][0]["folderId"] == home
    files = [("files", ("a.mp3", b"sound", "audio/mpeg"))]
    response = client.post("/api/jobs/upload", data={"folder": home}, files=files)
    assert response.json()["created"][0]["folderId"] == home


def test_an_unknown_folder_adds_nothing(client, tmp_path):
    body = {"urls": ["https://www.instagram.com/reel/a/"], "folderId": GONE}
    assert client.post("/api/jobs", json=body).status_code == 404
    files = [("files", ("a.mp3", b"sound", "audio/mpeg"))]
    for bad in (GONE, "x" * 500):
        response = client.post("/api/jobs/upload", data={"folder": bad}, files=files)
        assert response.status_code == 404
    assert found(client, "") == set()
    assert list((tmp_path / "media").iterdir()) == []


def test_reading_the_screen_is_the_queues_work(client, done, monkeypatch):
    job_id = done()
    queue = client.app.state.queue
    asked = []

    def read(given):
        asked.append(given)
        return queue.get(given)

    monkeypatch.setattr(queue, "read_screen", read, raising=False)
    assert client.post(f"/api/jobs/{job_id}/screen").json()["id"] == job_id
    assert asked == [job_id]


def shown(client, job_id, *texts):
    """As if the text in the video had been read."""
    db = client.app.state.queue.db
    lines = [Segment(id=i, start=i, end=i + 1, text=t) for i, t in enumerate(texts)]
    db.replace_segments(job_id, "screen", lines)
    db.update(job_id, screen="done")


def test_transcript_has_the_screen_once_read(client, done):
    job_id = done()
    db = client.app.state.queue.db
    db.update(job_id, screen="none")
    url = f"/api/jobs/{job_id}/transcript"
    assert client.get(url).json()["screen"] is None
    shown(client, job_id)
    assert client.get(url).json()["screen"] == []
    shown(client, job_id, "Açık")
    assert client.get(url).json()["screen"][0]["text"] == "Açık"
    assert found(client, "q=acik") == {job_id}


# Text of several


def several(client, **selection):
    response = client.post("/api/text", json=selection)
    assert response.status_code == 200, response.text
    return response.json()


def test_text_of_several(client, engine, done):
    a = done("a")
    shown(client, a, "One", "Two")
    mark(client, a, note="my note")
    engine.title = None
    b = done("b")
    client.app.state.queue.db.update(b, author=None, url=None, screen="none")
    body = several(client, ids=[b, GONE, a, a])
    assert body["count"] == 2
    assert body["text"] == (
        "# Untitled\n\nMerhaba dünya\n"
        "\n---\n\n"
        "# Kırmızı Şapka café\n"
        "ayşe · https://www.instagram.com/reel/a/\n\n"
        "Merhaba dünya\n\n"
        "On screen:\nOne\n\nTwo\n\n"
        "Note:\nmy note\n"
    )


def test_text_of_a_folder(client, engine, api, done):
    top = folder(client, "top")
    low = folder(client, "low", top)
    a, b, _ = done("a"), done("b"), done("loose")
    put(client, a, top)
    put(client, b, low)
    mark(client, b, used=True)
    engine.fail = RuntimeError("no")
    failed = api.add("failed")
    api.until(failed, value="error")
    put(client, failed, top)
    assert several(client, folderId=top)["count"] == 1
    assert several(client, folderId=top, inside=True)["count"] == 2
    assert several(client, folderId=top, inside=True, used=False)["count"] == 1
    assert several(client, folderId=None)["count"] == 1
    assert several(client, ids=[failed]) == {"text": "", "count": 0}
    assert client.post("/api/text", json={"folderId": GONE}).status_code == 404
    for bad in ({}, {"ids": []}, {"ids": [a], "folderId": top}):
        assert client.post("/api/text", json=bad).status_code == 400


def unzip(client, **selection):
    path = client.post("/api/bundle", json=selection).json()["path"]
    response = client.get(path)
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "application/zip"
    archive = zipfile.ZipFile(io.BytesIO(response.content))
    assert client.get(path).status_code == 404  # once only
    return archive, response


def test_a_bundle_mirrors_the_folders(client, engine, done):
    engine.title = "Same: title?"
    top = folder(client, "Top")
    low = folder(client, "a/b", top)
    twin = folder(client, "a?b", top)
    clash = folder(client, "CON", top)
    jobs = [done(name) for name in "abcde"]
    for job_id, place in zip(jobs, (top, top, low, twin, clash), strict=True):
        put(client, job_id, place)
    archive, response = unzip(client, folderId=top, inside=True)
    assert sorted(archive.namelist()) == [
        "Same title (2).txt",
        "Same title.txt",
        "_CON/Same title.txt",
        "a b (2)/Same title.txt",
        "a b/Same title.txt",
    ]
    assert 'filename="Top.zip"' in response.headers["content-disposition"]
    assert archive.read("Same title.txt").decode().startswith("# Same: title?\n")
    by_ids, _ = unzip(client, ids=[jobs[2]])
    assert by_ids.namelist() == ["Top/a b/Same title.txt"]


def test_bundles_are_few_and_short_lived(client, done, monkeypatch):
    job_id = done()
    offer = lambda: client.post("/api/bundle", json={"ids": [job_id]}).json()["path"]
    paths = [offer() for _ in range(library_module.MAX_BUNDLES + 1)]
    assert len(set(paths)) == len(paths)
    assert client.get(paths[0]).status_code == 404
    assert client.get(paths[1]).status_code == 200
    clock = time.monotonic() + library_module.BUNDLE_SECONDS + 1
    monkeypatch.setattr(library_module.time, "monotonic", lambda: clock)
    assert client.get(paths[2]).status_code == 404
    assert client.post("/api/bundle", json={"ids": [GONE]}).status_code == 409


def test_file_names_suit_both_systems():
    assert clean_name('a<b>:"c"/\\|?*d. ') == "a b c d"
    assert clean_name("..hidden..") == "hidden"
    assert clean_name("nul.txt") == "_nul.txt"
    assert clean_name("Console") == "Console"
    assert clean_name("\u202e\n", "folder") == "folder"
    assert len(clean_name("ก" * 80).encode()) <= 200
    taken: set[str] = set()
    names = [unique_name(n, ".txt", taken) for n in ("Ab", "aB", "ab (2)")]
    assert names == ["Ab.txt", "aB (2).txt", "ab (2) (2).txt"]


# Highlights


def add_highlight(client, job_id, **body):
    body = {"lang": "original", "segment": 0, "start": 0, "endSegment": 0, **body}
    return client.post(f"/api/jobs/{job_id}/highlights", json=body)


def listed(client, query=""):
    body = client.get(f"/api/highlights?{query}").json()
    return [h["text"] for h in body["highlights"]], body["total"]


def test_highlights_are_kept_changed_and_removed(client, done, sent):
    job_id = done()
    before = client.get(f"/api/jobs/{job_id}").json()
    sent.clear()
    made = add_highlight(client, job_id, text=" Merhaba ", end=8, note=" ")
    assert made.status_code == 201
    first = made.json()
    assert first["text"] == "Merhaba" and first["note"] is None
    assert first["jobId"] == job_id and first["endSegment"] == 0
    assert sent == [("highlights", {"jobId": job_id})]
    add_highlight(client, job_id, start=8, end=13, text="dünya", note="Şeker")
    assert listed(client) == (["dünya", "Merhaba"], 2)
    assert listed(client, "limit=1&offset=1") == (["Merhaba"], 2)
    assert listed(client, "q=dunya") == (["dünya"], 1)
    assert listed(client, "q=SEKER") == (["dünya"], 1)
    assert listed(client, "q=kirmizi+merh") == (["Merhaba"], 1)
    assert listed(client, "q=yok") == ([], 0)
    assert listed(client, f"job={job_id}")[1] == 2
    assert listed(client, f"job={GONE}")[1] == 0
    full = client.get("/api/highlights").json()["highlights"][0]
    assert full["title"] == "Kırmızı Şapka café" and full["author"] == "ayşe"

    url = f"/api/highlights/{first['id']}"
    assert client.patch(url, json={"note": "mine"}).json()["note"] == "mine"
    assert client.patch(url, json={"note": ""}).json()["note"] is None
    assert client.patch(url, json={}).status_code == 400
    assert client.delete(url).status_code == 204
    assert client.delete(url).status_code == 404
    assert client.get(f"/api/jobs/{job_id}").json() == before


def test_a_highlight_over_several_lines_and_emoji(client, done):
    job_id = done()
    shown(client, job_id, "🙂 bir  iki", "üç", "dört\n\nbeş")
    # The emoji is one character, though a page's own offsets count it twice.
    made = add_highlight(
        client, job_id, lang="screen", start=2, endSegment=2, end=4,
        text="bir iki\nüç dört",
    )  # fmt: skip
    assert made.status_code == 201, made.text
    assert made.json()["text"] == "bir iki üç dört"


@pytest.mark.parametrize(
    "body",
    [
        {"end": 7, "text": "Merhab!"},
        {"end": 99, "text": "Merhaba dünya"},
        {"start": 3, "end": 3, "text": "x"},
        {"start": 5, "end": 2, "text": "x"},
        {"endSegment": 1, "end": 1, "text": "x"},
        {"segment": 1, "end": 1, "text": "x"},
        {"lang": "english", "end": 7, "text": "Merhaba"},
        {"lang": "screen", "end": 7, "text": "Merhaba"},
        {"start": -1, "end": 7, "text": "Merhaba"},
        {"end": 7, "text": ""},
    ],
)
def test_a_highlight_must_match_what_is_there(client, done, body):
    response = add_highlight(client, done(), **body)
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "bad_request"


def test_highlights_hide_with_their_job_and_go_with_it(client, done):
    job_id = done()
    highlight = add_highlight(client, job_id, text="Merhaba", end=7).json()
    url = f"/api/highlights/{highlight['id']}"
    client.delete(f"/api/jobs/{job_id}")
    assert listed(client) == ([], 0)
    assert client.patch(url, json={"note": "x"}).status_code == 404
    assert client.delete(url).status_code == 404
    assert add_highlight(client, job_id, text="Merhaba", end=7).status_code == 404
    client.post(f"/api/jobs/{job_id}/restore")
    assert listed(client)[1] == 1
    client.delete(f"/api/jobs/{job_id}")
    client.app.state.queue.purge(0)
    count = client.app.state.queue.db.conn.execute("SELECT count(*) FROM highlights")
    assert count.fetchone()[0] == 0
