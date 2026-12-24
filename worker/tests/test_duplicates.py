"""A link that is already in the library (CONTRACT.md, Endpoints)."""

import threading

import pytest

from tests.conftest import wait_for

REEL = "https://www.instagram.com/reel/abc/"


def post(client, *urls, **extra):
    response = client.post("/api/jobs", json={"urls": list(urls), **extra})
    assert response.status_code == 201, response.text
    body = response.json()
    return [j["id"] for j in body["created"]], [j["id"] for j in body["existing"]]


@pytest.mark.parametrize("kind", ["reel", "p", "tv"])
def test_a_finished_post_is_not_added_twice(api, engine, kind):
    job_id = api.add()
    api.until(job_id)
    again = f"https://www.instagram.com/{kind}/abc/"
    assert post(api.client, again) == ([], [job_id])
    assert engine.fetches == 1
    # Another post, whose code only differs by case.
    assert post(api.client, "https://www.instagram.com/reel/ABC/")[1] == []


def test_a_post_still_being_worked_on_comes_back(api, engine):
    engine.block = True
    job_id = api.add()
    assert post(api.client, REEL) == ([], [job_id])
    api.until(job_id, "status", "transcribing")
    assert post(api.client, REEL) == ([], [job_id])


@pytest.mark.parametrize("status", ["error", "cancelled", "deleted"])
def test_failed_cancelled_and_deleted_jobs_do_not_count(api, status):
    job_id = api.add()
    api.until(job_id)
    if status == "deleted":
        api.client.delete(f"/api/jobs/{job_id}")
    else:
        api.client.app.state.queue.db.update(job_id, status=status)
    created, existing = post(api.client, REEL)
    assert len(created) == 1 and existing == [] and created != [job_id]


def test_again_always_makes_a_new_job_and_the_newest_one_counts(api):
    first = api.add()
    api.until(first)
    [second], existing = post(api.client, REEL, again=True)
    assert second != first and existing == []
    api.until(second)
    assert post(api.client, REEL) == ([], [second])


def test_mixed_and_repeated_links_keep_their_order(api):
    a, b = api.add("a"), api.add("b")
    url = "https://www.instagram.com/reel/{}/".format
    created, existing = post(api.client, url("b"), url("c"), "nope", url("a"), url("c"))
    assert existing == [b, a, created[0]]
    assert len(created) == 1


def test_a_split_post_comes_back_as_its_first_job(api, engine):
    engine.pictures, engine.items = 2, 2
    first = api.add()
    wait_for(
        lambda: (
            [j["status"] for j in api.client.get("/api/jobs").json()["jobs"]]
            == ["done"] * 3
        )
    )
    assert api.job(first)["itemIndex"] == 1
    assert post(api.client, REEL) == ([], [first])
    # Without the first, the next part stands for the post.
    api.client.delete(f"/api/jobs/{first}")
    [other] = post(api.client, REEL)[1]
    assert api.job(other)["itemIndex"] == 2


def test_two_requests_at_once_add_one_job(make_client):
    client = make_client(run_queue=False)
    results = []
    threads = [
        threading.Thread(target=lambda: results.append(post(client, REEL)))
        for _ in range(12)
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert sum(len(created) for created, _ in results) == 1
    assert client.get("/api/jobs").json()["total"] == 1


def test_the_lookup_uses_the_index(client):
    db = client.app.state.queue.db
    seen: list[str] = []
    db.conn.set_trace_callback(seen.append)
    db.find_post([REEL])
    db.conn.set_trace_callback(None)
    plan = db.conn.execute(f"EXPLAIN QUERY PLAN {seen[0]}").fetchall()
    assert any("jobs_url" in row["detail"] for row in plan)
