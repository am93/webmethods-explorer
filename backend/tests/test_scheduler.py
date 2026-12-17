import asyncio
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.services import scheduler

FIXTURE = Path(__file__).parent / "fixtures" / "sample"


@pytest.fixture
def app(paths, tmp_path):
    app = create_app(paths, static=tmp_path / "nostatic")
    with TestClient(app) as c:
        c.post("/api/instances", json={
            "name": "demo", "protocol": "http", "host": "fixture.local", "port": 5555,
            "username": "fixture", "verify_tls": True, "timeout_s": 30,
            "scan_config": {"source": "fixture", "fixture_dir": str(FIXTURE)},
        })
        yield app, c


def _enable(c, minutes=5):
    r = c.put("/api/settings", json={"scheduled_scan": {"enabled": True, "interval_minutes": minutes, "kind": "full"}})
    assert r.status_code == 200, r.text


async def test_disabled_schedule_starts_nothing(app):
    a, _ = app
    assert await scheduler.run_once(a) == []


async def test_due_when_never_scanned_then_not_until_interval(app):
    a, c = app
    _enable(c, 5)
    started = await scheduler.run_once(a)
    assert len(started) == 1
    for _ in range(100):
        if all(x["status"] not in ("queued", "running") for x in c.get("/api/scans").json()["items"]):
            break
        await asyncio.sleep(0.05)
    # Just scanned -> not due now, due after the interval has elapsed.
    now = datetime.now(UTC)
    cfg = scheduler.ScheduledScan(enabled=True, interval_minutes=5, kind="full")
    assert scheduler.due_instances(a.state.session_factory, cfg, now) == []
    assert len(scheduler.due_instances(a.state.session_factory, cfg, now + timedelta(minutes=6))) == 1
