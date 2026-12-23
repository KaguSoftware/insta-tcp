import pytest

from tests.conftest import PORT

GOOD_POST = {"X-Insa": "1"}


@pytest.mark.parametrize(
    ("method", "headers", "allowed"),
    [
        ("GET", {}, True),
        ("GET", {"Host": f"localhost:{PORT}"}, True),
        ("GET", {"Host": "127.0.0.1"}, False),
        ("GET", {"Host": "127.0.0.1:3000"}, False),
        ("GET", {"Host": f"evil.example:{PORT}"}, False),
        ("GET", {"Origin": "http://127.0.0.1:3000"}, True),
        ("GET", {"Origin": "http://localhost:3000"}, True),
        ("GET", {"Origin": "https://evil.example"}, False),
        ("GET", {"Origin": "null"}, False),
        ("GET", {"Sec-Fetch-Site": "same-origin"}, True),
        ("GET", {"Sec-Fetch-Site": "cross-site"}, False),
        ("POST", {}, False),
        ("POST", {"X-Insa": "0"}, False),
        ("POST", GOOD_POST, True),
        ("POST", GOOD_POST | {"Origin": "http://evil.example"}, False),
        ("POST", GOOD_POST | {"Sec-Fetch-Site": "cross-site"}, False),
        ("DELETE", {}, False),
        ("OPTIONS", {}, False),
    ],
)
def test_matrix(client, method, headers, allowed):
    client.headers.pop("X-Insa")
    for path in ("/api/health", "/nope"):
        response = client.request(method, path, headers=headers)
        assert (response.status_code != 403) is allowed
        assert not any(h.startswith("access-control") for h in response.headers)
        if not allowed and method != "HEAD":
            assert response.json()["error"]["code"] == "forbidden"


@pytest.mark.parametrize(
    "path", ["/docs", "/redoc", "/openapi.json", "/api/jobs/", "/nope"]
)
def test_unknown_paths_use_the_error_shape(client, path):
    response = client.get(path)
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "not_found"


@pytest.mark.parametrize(
    "request_args",
    [
        ("POST", "/api/jobs", {"json": {"urls": []}}),
        ("POST", "/api/jobs", {"json": {"urls": ["x"] * 51}}),
        (
            "POST",
            "/api/jobs",
            {"content": b"{", "headers": {"content-type": "application/json"}},
        ),
        ("GET", "/api/jobs?limit=abc", {}),
        ("PUT", "/api/jobs", {}),
        ("POST", "/api/jobs/upload", {"content": b"x"}),
    ],
)
def test_bad_input_uses_the_error_shape(client, request_args):
    method, path, kwargs = request_args
    response = client.request(method, path, **kwargs)
    assert 400 <= response.status_code < 500
    assert set(response.json()["error"]) == {"code", "message", "hint"}


@pytest.mark.parametrize("job_id", ["..", "%2e%2e", "a" * 31, "A" * 32, "..%5c..%5cx"])
def test_ids_are_checked(client, job_id):
    for suffix in ("", "/audio", "/thumbnail"):
        response = client.get(f"/api/jobs/{job_id}{suffix}")
        assert response.status_code == 404
        assert response.json()["error"]["code"] == "not_found"
