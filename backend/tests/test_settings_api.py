import pytest
from _mount import make_client


@pytest.fixture
def client(paths, tmp_path):
    with make_client(paths, tmp_path) as c:
        yield c


def test_defaults(client):
    r = client.get("/api/settings").json()
    assert r["scheduled_scan"] == {"enabled": False, "interval_minutes": 1440, "kind": "incremental"}
    assert "data_dir" in r


def test_roundtrip(client):
    body = {"scheduled_scan": {"enabled": True, "interval_minutes": 60, "kind": "full"}}
    assert client.put("/api/settings", json=body).status_code == 200
    assert client.get("/api/settings").json()["scheduled_scan"] == body["scheduled_scan"]
    body["scheduled_scan"]["interval_minutes"] = 10
    client.put("/api/settings", json=body)
    assert client.get("/api/settings").json()["scheduled_scan"]["interval_minutes"] == 10


@pytest.mark.parametrize("body", [
    {"scheduled_scan": {"enabled": True, "interval_minutes": 4, "kind": "full"}},
    {"scheduled_scan": {"enabled": True, "interval_minutes": 60, "kind": "bogus"}},
    {"scheduled_scan": {"enabled": True, "extra": 1}},
    {"evil_key": 1},
])
def test_rejects_invalid_and_unknown(client, body):
    assert client.put("/api/settings", json=body).status_code == 422
    assert client.get("/api/settings").json()["scheduled_scan"]["enabled"] is False
