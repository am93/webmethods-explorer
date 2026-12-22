"""POST /api/application/shutdown: guards, the stop it triggers and what happens to a running scan."""
from __future__ import annotations

import threading

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.portable import startup

URL = "/api/application/shutdown"


@pytest.fixture
def app(paths, tmp_path):
    return create_app(paths, static=tmp_path / "nostatic")


@pytest.fixture
def stops(app):
    calls: list[bool] = []
    app.state.request_shutdown = lambda: calls.append(True)
    return calls


def local(app, **kwargs):
    return TestClient(app, client=("127.0.0.1", 50000), **kwargs)


def test_shutdown_from_this_computer(app, stops):
    with local(app) as c:
        assert c.get("/api/application").json()["can_shutdown"] is True
        res = c.post(URL)
    assert (res.status_code, res.json()) == (202, {"status": "stopping"})
    assert stops == [True]


@pytest.mark.parametrize("client", ["192.168.1.20", "10.0.0.1", "testclient", "2001:db8::1"])
def test_refused_for_other_computers(app, stops, client):
    with TestClient(app, client=(client, 50000)) as c:
        assert c.post(URL).status_code == 403
        assert c.get("/api/application").json()["can_shutdown"] is False
    assert stops == []


@pytest.mark.parametrize("client", ["::1", "::ffff:127.0.0.1", "127.0.0.2"])
def test_other_loopback_forms(app, stops, client):
    with TestClient(app, client=(client, 50000)) as c:
        assert c.post(URL).status_code == 202


@pytest.mark.parametrize("headers,status", [
    ({"X-Requested-With": "nope"}, 403),
    ({"Origin": "http://evil.example"}, 403),
    ({"Origin": "null"}, 403),
    ({"Host": "evil.example"}, 400),
])
def test_request_guard_applies(app, stops, headers, status):
    with local(app) as c:
        assert c.post(URL, headers=headers).status_code == status
    assert stops == []


def test_get_does_not_shut_down(app, stops):
    with local(app) as c:
        assert c.get(URL).status_code in (404, 405)
    assert stops == []


def test_not_available_without_the_portable_launcher(app):
    with local(app) as c:
        assert c.get("/api/application").json()["can_shutdown"] is False
        res = c.post(URL)
    assert res.status_code == 409
    assert "launcher" in res.json()["detail"]


def test_exit_backstop_ends_a_process_that_does_not(monkeypatch, caplog):
    done = threading.Event()
    codes: list[int] = []
    monkeypatch.setattr(startup.os, "_exit", lambda code: (codes.append(code), done.set()))
    timer = startup._arm_exit_backstop(0.05)
    assert timer.daemon
    assert done.wait(5) and codes == [0]
    assert "exiting anyway" in caplog.text


def test_no_scan_can_start_once_shutdown_is_accepted(app, stops, tmp_path):
    with local(app) as c:
        iid = c.post("/api/instances", json={"name": "A", "scan_config": {
            "source": "folder", "folder_path": str(tmp_path)}}).json()["id"]
        assert c.post(URL).status_code == 202
        res = c.post("/api/scans", json={"instance_id": iid, "kind": "full"})
        assert res.status_code == 409, res.text
        assert c.get("/api/scans").json()["total"] == 0
