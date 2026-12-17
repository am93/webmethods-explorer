from __future__ import annotations

import shutil
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.api import scans as scans_api
from app.database.models import IntegrationServerInstance
from app.main import create_app
from app.scanner.fixture_source import FixtureInventorySource
from app.services import scan_service

FIX = Path(__file__).parent / "fixtures"


@pytest.fixture
def client(paths, tmp_path):
    app = create_app(paths, static=tmp_path / "nostatic")
    if "/api/scans" not in {getattr(r, "path", "") for r in app.routes}:
        app.include_router(scans_api.router)
        app.router.routes.sort(key=lambda r: getattr(r, "path", "") == "/{path:path}")
    with TestClient(app) as c:
        yield c


@pytest.fixture
def fx(tmp_path):
    d = tmp_path / "fx"
    shutil.copytree(FIX / "sample", d)
    return d


def mk(client, name, fixture_dir, **cfg):
    sf = client.app.state.session_factory
    with sf() as s, s.begin():
        i = IntegrationServerInstance(name=name, host="h", port=1, username="u",
                                      scan_config={"source": "fixture", "fixture_dir": str(fixture_dir), **cfg})
        s.add(i)
        s.flush()
        return i.id


def wait_done(client, sid, timeout=10):
    end = time.time() + timeout
    while time.time() < end:
        body = client.get(f"/api/scans/{sid}").json()
        if body["status"] not in ("queued", "running"):
            return body
        time.sleep(0.05)
    raise AssertionError("scan did not finish")


def test_start_get_list_errors_via_default_factory(client, fx):
    iid = mk(client, "A", fx)
    r = client.post("/api/scans", json={"instance_id": iid, "kind": "full"})
    assert r.status_code == 202
    sid = r.json()["id"]
    assert r.json()["status"] in ("queued", "running", "succeeded")
    body = wait_done(client, sid)
    assert body["status"] == "succeeded" and body["complete"] is True
    assert body["assets_discovered"] == 13 and body["duration_s"] is not None
    lst = client.get("/api/scans", params={"instance_id": iid}).json()
    assert lst["total"] == 1 and lst["items"][0]["id"] == sid
    errs = client.get(f"/api/scans/{sid}/errors").json()
    assert errs["total"] == 2 and {e["phase"] for e in errs["items"]} == {"extraction", "references"}
    assert client.get("/api/scans/nope").status_code == 404
    assert client.get("/api/scans/nope/errors").status_code == 404
    # finished scan cannot be cancelled
    assert client.post(f"/api/scans/{sid}/cancel").status_code == 409


def test_validation_and_unknown_instance(client, fx):
    assert client.post("/api/scans", json={"instance_id": "missing", "kind": "full"}).status_code == 404
    iid = mk(client, "A", fx)
    assert client.post("/api/scans", json={"instance_id": iid, "kind": "package"}).status_code == 422
    assert client.post("/api/scans", json={"instance_id": iid, "kind": "bogus"}).status_code == 422


def test_conflict_and_cancel(client, fx):
    iid = mk(client, "A", fx, fixture_latency_s=0.3, concurrency=1)
    sid = client.post("/api/scans", json={"instance_id": iid, "kind": "full"}).json()["id"]
    assert client.post("/api/scans", json={"instance_id": iid, "kind": "incremental"}).status_code == 409
    assert client.post(f"/api/scans/{sid}/cancel").status_code == 200
    assert wait_done(client, sid)["status"] == "cancelled"
    assert client.post(f"/api/scans/{sid}/cancel").status_code == 409


def test_custom_factory_and_startup_recover(client, fx):
    calls = []

    def factory(inst):
        calls.append(inst.name)
        return FixtureInventorySource(fx)

    client.app.state.inventory_source_factory = factory
    sf = client.app.state.session_factory
    with sf() as s, s.begin():
        i = IntegrationServerInstance(name="plain", host="h", port=1, username="u")
        s.add(i)
        s.flush()
        iid = i.id
    sid = client.post("/api/scans", json={"instance_id": iid, "kind": "incremental"}).json()["id"]
    assert wait_done(client, sid)["status"] == "succeeded" and calls == ["plain"]
    # stale 'running' row from a previous process
    from app.database.models import Scan
    with sf() as s, s.begin():
        s.add(Scan(id="stale", instance_id=iid, kind="full", status="running"))
    import asyncio
    assert asyncio.run(scan_service.startup_recover(client.app)) == 1
    assert client.get("/api/scans/stale").json()["status"] == "interrupted"
