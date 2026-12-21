"""``ticket`` filter on packages, package tree, search and asset list."""
from __future__ import annotations

from datetime import UTC, datetime

import pytest

from app.database.models import AssetTicket, IntegrationServerInstance, Package
from app.database.repository import normalize_ticket
from tests import test_api_inventory as inv

mk_asset = inv.mk_asset
client = inv.client  # the shared fixture


def _tag(s, a, *tickets):
    s.flush()
    for t in tickets:
        s.add(AssetTicket(asset_id=a.id, instance_id=a.instance_id, ticket=t))


@pytest.fixture
def tk(client):
    sf = client.app.state.session_factory
    with sf() as s:
        a = IntegrationServerInstance(name="A", host="a", port=1, username="u")
        b = IntegrationServerInstance(name="B", host="b", port=1, username="u")
        s.add_all([a, b])
        s.flush()
        for inst in (a, b):
            for p in ("PkgOne", "PkgTwo", "PkgThree"):
                s.add(Package(instance_id=inst.id, name=p, version="1.0", enabled=True))
        s.flush()
        _tag(s, mk_asset(s, a.id, "PkgOne", "orders.api.v2:getOrder"), "XYZ-1")
        _tag(s, mk_asset(s, a.id, "PkgOne", "orders.api:getOrderLines"), "XYZ-1", "XYZ-2")
        _tag(s, mk_asset(s, a.id, "PkgOne", "orders.api:other"), "XYZ-2")
        mk_asset(s, a.id, "PkgOne", "orders:plain")
        _tag(s, mk_asset(s, a.id, "PkgOne", "root:top"), "XYZ-1")
        _tag(s, mk_asset(s, a.id, "PkgTwo", "billing:big"), "XYZ-10")
        _tag(s, mk_asset(s, a.id, "PkgTwo", "billing:gone", removed_at=datetime.now(UTC)), "XYZ-1")
        mk_asset(s, a.id, "PkgThree", "misc:none")
        _tag(s, mk_asset(s, b.id, "PkgThree", "x:getOrder"), "XYZ-1")
        s.commit()
        return {"a": a.id, "b": b.id}


def pk(client, iid, **params):
    r = client.get(f"/api/instances/{iid}/packages", params=params)
    assert r.status_code == 200
    return r.json()


def tree(client, iid, pkg, **params):
    r = client.get(f"/api/instances/{iid}/packages/{pkg}/tree", params=params)
    assert r.status_code == 200
    return [(n["kind"], n["label"], n.get("child_count")) for n in r.json()["nodes"]]


def test_normalize_ticket():
    assert normalize_ticket("  xyz-1 ") == "XYZ-1"
    assert normalize_ticket(None) == ""


def test_packages_whole_name_and_case(client, tk):
    a = tk["a"]
    assert [p["name"] for p in pk(client, a)["items"]] == ["PkgOne", "PkgThree", "PkgTwo"]
    body = pk(client, a, ticket="xyz-1")
    assert [p["name"] for p in body["items"]] == ["PkgOne"] and body["total"] == 1  # removed one ignored
    assert [p["name"] for p in pk(client, a, ticket="XYZ-10")["items"]] == ["PkgTwo"]
    assert pk(client, a, ticket="XYZ-")["items"] == []  # whole name only, no prefix


def test_packages_paging_total(client, tk):
    body = pk(client, tk["a"], ticket="XYZ-2", limit=1, offset=0)
    assert body["total"] == 1 and len(body["items"]) == 1
    assert pk(client, tk["a"], ticket="XYZ-2", limit=1, offset=1)["items"] == []


@pytest.mark.parametrize("t", ["NOPE-1", "' OR 1=1 --", "%", "XYZ-1; DROP TABLE asset", "\x00"])
def test_unknown_or_hostile_ticket_is_empty_page(client, tk, t):
    body = pk(client, tk["a"], ticket=t)
    assert body["items"] == [] and body["total"] == 0
    assert client.get("/api/search", params={"q": "get", "ticket": t}).json()["total"] == 0
    assert client.get(f"/api/instances/{tk['a']}/assets", params={"ticket": t}).json()["total"] == 0
    assert tree(client, tk["a"], "PkgOne", ticket=t) == []


def test_ticket_too_long_rejected(client, tk):
    assert client.get(f"/api/instances/{tk['a']}/packages", params={"ticket": "A" * 65}).status_code == 422


def test_tree_root_only_paths_to_ticketed(client, tk):
    a = tk["a"]
    assert tree(client, a, "PkgOne") == [
        ("folder", "orders", 2), ("folder", "root", 1)]  # unchanged without ticket
    assert tree(client, a, "PkgOne", ticket="xyz-1") == [
        ("folder", "orders", 1), ("folder", "root", 1)]
    # XYZ-2 never touches 'root'
    assert tree(client, a, "PkgOne", ticket="XYZ-2") == [("folder", "orders", 1)]


def test_tree_levels_only_matching_entities(client, tk):
    a = tk["a"]
    assert tree(client, a, "PkgOne", path="orders", ticket="XYZ-1") == [("folder", "api", 2)]
    assert tree(client, a, "PkgOne", path="orders.api", ticket="XYZ-1") == [
        ("folder", "v2", 1), ("asset", "getOrderLines", None)]
    assert tree(client, a, "PkgOne", path="orders.api", ticket="XYZ-2") == [
        ("asset", "getOrderLines", None), ("asset", "other", None)]
    assert tree(client, a, "PkgOne", path="orders.api.v2", ticket="XYZ-1") == [
        ("asset", "getOrder", None)]
    assert tree(client, a, "PkgOne", path="orders", ticket="XYZ-10") == []


def test_tree_ignores_removed(client, tk):
    assert tree(client, tk["a"], "PkgTwo", ticket="XYZ-1") == []


def test_search_combines_ticket_text_and_filters(client, tk):
    def names(**p):
        r = client.get("/api/search", params=p).json()
        return sorted((i["instance_id"] == tk["a"], i["qualified_name"]) for i in r["items"]), r["total"]

    assert names(q="getOrder")[1] == 3
    items, total = names(q="getOrder", ticket="xyz-1")
    assert total == 3  # a: v2:getOrder, getOrderLines ; b: x:getOrder
    items, total = names(q="getOrder", ticket="XYZ-1", instance_id=tk["a"])
    assert total == 2
    assert names(q="getOrder", ticket="XYZ-2", instance_id=tk["a"])[1] == 1
    assert names(q="getOrder", ticket="XYZ-2", package="PkgTwo")[1] == 0
    assert names(q="big", ticket="XYZ-1")[1] == 0  # big only has XYZ-10
    assert names(q="big", ticket="XYZ-10")[1] == 1
    assert all("billing:gone" != n for _, n in names(q="gone", ticket="XYZ-1")[0])  # removed


def test_asset_list_ticket(client, tk):
    r = client.get(f"/api/instances/{tk['a']}/assets", params={"ticket": "xyz-1"}).json()
    assert r["total"] == 3 and all("XYZ-1" in i["tickets"] for i in r["items"])
    r = client.get(f"/api/instances/{tk['a']}/assets",
                   params={"ticket": "XYZ-1", "package": "PkgOne", "limit": 1}).json()
    assert r["total"] == 3 and len(r["items"]) == 1
    assert client.get(f"/api/instances/{tk['a']}/assets", params={"ticket": "XYZ-100"}).json()["total"] == 0
    assert client.get(f"/api/instances/{tk['a']}/assets").json()["total"] == 7  # removed excluded


# ------------------------------------------------- package tickets (package details)


def ptk(client, iid, pkg, status=200):
    r = client.get(f"/api/instances/{iid}/packages/{pkg}/tickets")
    assert r.status_code == status, r.text
    return r.json()


def test_package_tickets_distinct_with_counts(client, tk):
    body = ptk(client, tk["a"], "PkgOne")
    assert body["package"] == "PkgOne"
    assert body["tickets"] == [{"ticket": "XYZ-1", "asset_count": 3}, {"ticket": "XYZ-2", "asset_count": 2}]


def test_package_tickets_exclude_removed_assets(client, tk):
    # billing:gone (removed) carries XYZ-1: not listed
    assert ptk(client, tk["a"], "PkgTwo")["tickets"] == [{"ticket": "XYZ-10", "asset_count": 1}]


def test_package_tickets_instance_isolation_and_empty(client, tk):
    assert ptk(client, tk["a"], "PkgThree")["tickets"] == []  # B's PkgThree has XYZ-1
    assert ptk(client, tk["b"], "PkgThree")["tickets"] == [{"ticket": "XYZ-1", "asset_count": 1}]


def test_package_tickets_unknown_package_or_instance_404(client, tk):
    ptk(client, tk["a"], "NoSuchPkg", status=404)
    ptk(client, "no-such-instance", "PkgOne", status=404)


def test_package_tickets_ignore_ticket_filter(client, tk):
    r = client.get(f"/api/instances/{tk['a']}/packages/PkgOne/tickets", params={"ticket": "XYZ-2"})
    assert [t["ticket"] for t in r.json()["tickets"]] == ["XYZ-1", "XYZ-2"]


def test_package_tickets_natural_sort_and_many(client, tk):
    sf = client.app.state.session_factory
    with sf() as s:
        s.add(Package(instance_id=tk["a"], name="Big", version="1", enabled=True))
        a = mk_asset(s, tk["a"], "Big", "big:one")
        _tag(s, a, "XYZ-10", "XYZ-2", "ABC-5", "XYZ-100", "AB1-3")
        for i in range(600):  # many assets and tickets
            _tag(s, mk_asset(s, tk["a"], "Big", f"big:n{i}"), f"QQQ-{i}", "XYZ-2")
        s.commit()
    got = ptk(client, tk["a"], "Big")["tickets"]
    assert [t["ticket"] for t in got[:5]] == ["AB1-3", "ABC-5", "QQQ-0", "QQQ-1", "QQQ-2"]
    assert [t["ticket"] for t in got[-3:]] == ["XYZ-2", "XYZ-10", "XYZ-100"]
    assert len(got) == 605
    assert next(t for t in got if t["ticket"] == "XYZ-2")["asset_count"] == 601


def test_ticket_sort_key():
    from app.database.repository import ticket_sort_key
    assert sorted(["XYZ-10", "XYZ-9", "AB-100", "ODD"], key=ticket_sort_key) == ["AB-100", "ODD", "XYZ-9", "XYZ-10"]
