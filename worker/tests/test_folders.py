"""Folders and subfolders."""

import sqlite3
from contextlib import closing

import pytest

from app.db import Database
from tests.test_db import OLD_JOBS


@pytest.fixture
def make(client):
    def make(name, parent=None, status=201):
        response = client.post("/api/folders", json={"name": name, "parentId": parent})
        assert response.status_code == status, response.text
        return response.json()["id"] if status == 201 else response.json()["error"]

    return make


def names(client):
    return [f["name"] for f in client.get("/api/folders").json()["folders"]]


def put(client, job_id, folder_id):
    return client.put(f"/api/jobs/{job_id}/folder", json={"folderId": folder_id})


def inside(client, folder_id):
    body = client.get(f"/api/jobs?folder={folder_id}").json()
    assert body["total"] == len(body["jobs"])
    return [job["id"] for job in body["jobs"]]


def test_create_list_and_subfolders(client, make):
    software = make("  Software \n ")
    make("cooking")
    make("Front end", software)
    assert names(client) == ["cooking", "Front end", "Software"]
    folders = client.get("/api/folders").json()["folders"]
    assert folders[1]["parentId"] == software and folders[2]["parentId"] is None


def test_names_must_be_usable_and_differ_in_one_place(make):
    software = make("Software")
    for bad in ("", "   ", "x" * 61, None):
        assert make(bad, status=400)["code"] == "bad_request"
    assert "already" in make("SOFTWARE", status=409)["message"]
    make("Software", software)
    assert make("x", "f" * 32, status=404)["code"] == "not_found"


def test_rename_and_move(client, make):
    a, b = make("a"), make("b")
    url = f"/api/folders/{a}"
    renamed = client.patch(url, json={"name": "c"}).json()
    assert renamed == {"id": a, "name": "c", "parentId": None}
    assert client.patch(url, json={"parentId": b}).json()["parentId"] == b
    assert client.patch(url, json={"name": "c"}).status_code == 200
    assert client.patch(url, json={"parentId": None}).json()["parentId"] is None
    for body in ({}, {"name": None}, {"name": " "}):
        assert client.patch(url, json=body).status_code == 400


def test_a_folder_never_goes_inside_itself(client, make):
    a = make("a")
    b = make("b", a)
    for target in (a, b):
        moved = client.patch(f"/api/folders/{a}", json={"parentId": target})
        assert moved.status_code == 409


def test_depth_is_limited_when_making_and_moving(client, make):
    parent = None
    for level in range(5):
        parent = make(str(level), parent)
    assert "deep" in make("too deep", parent, status=409)["message"]
    top = make("top")
    first = client.get("/api/folders").json()["folders"][0]["id"]
    assert (
        client.patch(f"/api/folders/{first}", json={"parentId": top}).status_code == 409
    )


def test_sorting_transcripts(client, api, make):
    a, b = make("a"), make("b")
    one, two = api.add("one"), api.add("two")
    assert api.until(one)["folderId"] is None
    assert put(client, one, a).json()["folderId"] == a
    put(client, two, a)
    assert set(inside(client, a)) == {one, two}
    put(client, two, b)
    assert (inside(client, a), inside(client, b)) == ([one], [two])
    assert put(client, one, None).json()["folderId"] is None
    assert inside(client, a) == []
    assert put(client, one, "f" * 32).status_code == 404
    assert put(client, "f" * 32, a).status_code == 404
    assert client.put(f"/api/jobs/{one}/folder", json={}).status_code == 400


def test_a_folder_stays_through_a_retry_and_a_search_can_be_limited_to_it(
    client, api, engine, make
):
    a = make("a")
    engine.fail = RuntimeError("no")
    job_id = api.add()
    api.until(job_id, value="error")
    put(client, job_id, a)
    engine.fail = None
    client.post(f"/api/jobs/{job_id}/retry")
    assert api.until(job_id)["folderId"] == a
    other = api.add("other")
    api.until(other)
    assert client.get("/api/jobs?q=merhaba").json()["total"] == 2
    assert client.get(f"/api/jobs?q=merhaba&folder={a}").json()["total"] == 1


def test_deleting_a_folder_keeps_what_is_inside(client, api, make):
    top = make("top")
    middle = make("middle", top)
    make("leaf", middle)
    kept, undone = api.add("kept"), api.add("undone")
    for job_id in (kept, undone):
        api.until(job_id)
        put(client, job_id, middle)
    client.delete(f"/api/jobs/{undone}")
    assert client.delete(f"/api/folders/{middle}").status_code == 204
    assert client.delete(f"/api/folders/{middle}").status_code == 404
    folders = {f["name"]: f for f in client.get("/api/folders").json()["folders"]}
    assert folders["leaf"]["parentId"] == top and "middle" not in folders
    assert inside(client, top) == [kept]
    restored = client.post(f"/api/jobs/{undone}/restore").json()
    assert restored["folderId"] == top
    client.delete(f"/api/folders/{top}")
    assert api.job(kept)["folderId"] is None


def test_folders_are_announced_and_in_the_snapshot(client, make, monkeypatch):
    queue = client.app.state.queue
    sent = []
    monkeypatch.setattr(queue.hub, "publish", lambda *event: sent.append(event))
    a = make("a")
    client.delete(f"/api/folders/{a}")
    assert sent == [
        ("folders", {"folders": [{"id": a, "name": "a", "parentId": None}], "moved": None}),
        ("folders", {"folders": [], "moved": {"from": a, "to": None}}),
    ]  # fmt: skip
    make("b")
    assert [f["name"] for f in queue.snapshot()["folders"]] == ["b"]


def test_an_older_library_gets_folders(tmp_path):
    with closing(sqlite3.connect(tmp_path / "old.db")) as old:
        old.executescript(OLD_JOBS)
    db = Database(tmp_path / "old.db")
    db.open()
    jobs, _ = db.list_jobs("", 50, 0)
    assert jobs and all(job.folder_id is None for job in jobs)
    db.close()
