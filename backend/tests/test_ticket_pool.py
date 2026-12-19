"""Release check: the per-instance pool of reference tickets (storage + API)."""
import pytest
from sqlalchemy import func, select, text

from app.database.database import run_migrations
from app.database.models import Asset, AssetTicket, TicketPoolEntry, utcnow

NOHDR = {"X-Requested-With": ""}


def _instance(client, name="A"):
    folder = client.app.state.paths.data  # any existing directory
    r = client.post("/api/instances",
                    json={"name": name, "scan_config": {"source": "folder", "folder_path": str(folder)}})
    assert r.status_code in (200, 201), r.text
    return r.json()["id"]


def _asset(s, iid, name, package, tickets, removed=False):
    a = Asset(instance_id=iid, package_name=package, qualified_name=f"x:{name}", namespace_path="x",
              name=name, asset_type="flow", removed_at=utcnow() if removed else None)
    s.add(a)
    s.flush()
    for t in tickets:
        s.add(AssetTicket(asset_id=a.id, instance_id=iid, ticket=t))
    return a.id


def _url(iid, suffix=""):
    return f"/api/instances/{iid}/ticket-pool{suffix}"


def test_empty_pool_and_unknown_instance(client):
    iid = _instance(client)
    assert client.get(_url(iid)).json()["tickets"] == []
    assert client.get(_url("nope")).status_code == 404
    assert client.put(_url("nope"), json={"tickets": []}).status_code == 404
    assert client.post(_url("nope"), json={"tickets": ["A-1"]}).status_code == 404
    assert client.delete(_url("nope", "/A-1")).status_code == 404


def test_put_normalises_dedupes_and_sorts(client):
    iid = _instance(client)
    r = client.put(_url(iid), json={"tickets": [" xyz-2 ", "XYZ-1", "xyz-1", "Abc-10"]})
    assert r.status_code == 200
    assert [t["ticket"] for t in r.json()["tickets"]] == ["ABC-10", "XYZ-1", "XYZ-2"]
    assert client.get(_url(iid)).json()["tickets"] == r.json()["tickets"]
    # PUT replaces
    r = client.put(_url(iid), json={"tickets": ["X-9"]})
    assert [t["ticket"] for t in r.json()["tickets"]] == ["X-9"]
    assert client.put(_url(iid), json={"tickets": []}).json()["tickets"] == []


@pytest.mark.parametrize("bad", ["XYZ", "1-2", "XYZ-", "XYZ-1234567890123", "IN T-1", "ÄB-1", "IN-1-2", "-1", ""])
def test_invalid_ticket_is_422_naming_the_first_invalid_entry(client, bad):
    iid = _instance(client)
    client.put(_url(iid), json={"tickets": ["OK-1"]})
    for method in (client.put, client.post):
        r = method(_url(iid), json={"tickets": ["GOOD-1", bad, "also bad"]})
        assert r.status_code == 422
        assert (bad.strip() or "(empty)") in r.json()["detail"]
        assert "also bad" not in r.text.lower()
    assert [t["ticket"] for t in client.get(_url(iid)).json()["tickets"]] == ["OK-1"]  # nothing was changed


def test_too_long_entry_is_422_and_changes_nothing(client):
    iid = _instance(client)
    client.put(_url(iid), json={"tickets": ["OK-1"]})
    for method in (client.put, client.post):
        assert method(_url(iid), json={"tickets": ["A" * 201]}).status_code == 422
    assert client.put(_url(iid), json={"tickets": ["OK-1", "A" * 200]}).status_code == 422  # invalid ticket, not too long
    assert [t["ticket"] for t in client.get(_url(iid)).json()["tickets"]] == ["OK-1"]


def test_cap_of_200(client):
    iid = _instance(client)
    many = [f"T-{i}" for i in range(200)]
    assert client.put(_url(iid), json={"tickets": many}).status_code == 200
    assert client.put(_url(iid), json={"tickets": many + ["T-200"]}).status_code == 422
    assert client.post(_url(iid), json={"tickets": ["T-200"]}).status_code == 422
    assert client.post(_url(iid), json={"tickets": ["t-5"]}).status_code == 200  # already there: no growth
    assert len(client.get(_url(iid)).json()["tickets"]) == 200
    # duplicates do not count towards the cap
    assert client.put(_url(iid), json={"tickets": many + many}).status_code == 200


def test_post_adds_and_delete_is_idempotent(client):
    iid = _instance(client)
    client.put(_url(iid), json={"tickets": ["A-1"]})
    r = client.post(_url(iid), json={"tickets": ["b-2", "a-1"]})
    assert [t["ticket"] for t in r.json()["tickets"]] == ["A-1", "B-2"]
    assert client.delete(_url(iid, "/b-2")).status_code == 204
    assert client.delete(_url(iid, "/B-2")).status_code == 204  # absent: still 204
    assert client.delete(_url(iid, "/not%20valid")).status_code == 204
    assert [t["ticket"] for t in client.get(_url(iid)).json()["tickets"]] == ["A-1"]


def test_counts_ignore_removed_assets_and_are_per_instance(client):
    i1, i2 = _instance(client, "A"), _instance(client, "B")
    sf = client.app.state.session_factory
    with sf() as s:
        _asset(s, i1, "a", "P1", ["XYZ-1"])
        _asset(s, i1, "b", "P1", ["XYZ-1", "XYZ-2"])
        _asset(s, i1, "c", "P2", ["XYZ-1"])
        _asset(s, i1, "d", "P3", ["XYZ-1"], removed=True)
        _asset(s, i2, "e", "P9", ["XYZ-1"])
        s.commit()
    client.put(_url(i1), json={"tickets": ["xyz-1", "XYZ-2", "XYZ-3"]})
    got = {t["ticket"]: t for t in client.get(_url(i1)).json()["tickets"]}
    assert (got["XYZ-1"]["asset_count"], got["XYZ-1"]["package_count"]) == (3, 2)
    assert (got["XYZ-2"]["asset_count"], got["XYZ-2"]["package_count"]) == (1, 1)
    assert (got["XYZ-3"]["asset_count"], got["XYZ-3"]["package_count"]) == (0, 0)
    assert client.get(_url(i2)).json()["tickets"] == []  # pools are per instance


def test_pool_is_removed_with_the_instance(client):
    iid = _instance(client)
    client.put(_url(iid), json={"tickets": ["A-1", "B-2"]})
    assert client.delete(f"/api/instances/{iid}").status_code in (200, 204)
    with client.app.state.session_factory() as s:
        assert s.scalar(select(func.count()).select_from(TicketPoolEntry)) == 0


def test_changes_need_the_custom_header(client):
    iid = _instance(client)
    assert client.put(_url(iid), json={"tickets": ["A-1"]}, headers=NOHDR).status_code == 403
    assert client.post(_url(iid), json={"tickets": ["A-1"]}, headers=NOHDR).status_code == 403
    assert client.delete(_url(iid, "/A-1"), headers=NOHDR).status_code == 403
    assert client.get(_url(iid), headers=NOHDR).status_code == 200
    assert client.get(_url(iid)).json()["tickets"] == []


def test_migration_0006_creates_the_table_from_0005(client):
    engine = client.app.state.engine
    with engine.begin() as c:
        c.execute(text("DROP TABLE ticket_pool"))
        c.execute(text("UPDATE alembic_version SET version_num = '0005'"))
    run_migrations(engine)
    with engine.connect() as c:
        assert c.execute(text("SELECT version_num FROM alembic_version")).scalar() == "0006"
        cols = {r[1]: r for r in c.execute(text("PRAGMA table_info(ticket_pool)"))}
        assert set(cols) == {"instance_id", "ticket", "added_at"}
        assert cols["instance_id"][5] and cols["ticket"][5]  # composite primary key
        fks = c.execute(text("PRAGMA foreign_key_list(ticket_pool)")).all()
        assert fks and fks[0][2] == "integration_server_instance" and fks[0][6] == "CASCADE"
    iid = _instance(client)
    assert client.put(_url(iid), json={"tickets": ["A-1"]}).status_code == 200
