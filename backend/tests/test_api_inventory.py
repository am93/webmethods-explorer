from datetime import UTC, datetime
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.api import assets, instances, packages
from app.api import search as search_api
from app.database.models import Asset, IntegrationServerInstance, Package, Scan
from app.main import create_app


@pytest.fixture
def client(paths, tmp_path):
    """Local override: mounts the inventory routers itself so the tests pass whether
    or not main.py has registered them yet."""
    app = create_app(paths, static=tmp_path / "nostatic")
    registered = {getattr(r, "path", "") for r in app.routes}
    if "/api/search" not in registered:
        for m in (instances, packages, assets, search_api):
            app.include_router(m.router)
        # keep the SPA catch-all last
        app.router.routes.sort(key=lambda r: getattr(r, "path", "") == "/{path:path}")
    with TestClient(app) as c:
        yield c


def inst_body(folder, **kw):
    b = {"name": "dev", "scan_config": {"source": "folder", "folder_path": str(folder)}}
    b.update(kw)
    return b


def mk_asset(s, iid, pkg, qn, typ="flow", **kw):
    ns, _, name = qn.rpartition(":")
    a = Asset(instance_id=iid, package_name=pkg, qualified_name=qn, namespace_path=ns,
              name=name, asset_type=typ, raw={"k": qn}, **kw)
    s.add(a)
    return a


@pytest.fixture
def seeded(client):
    """Two instances; same asset name 'getOrder' in two packages and two instances."""
    sf = client.app.state.session_factory
    with sf() as s:
        a = IntegrationServerInstance(name="A", host="a", port=1, username="u")
        b = IntegrationServerInstance(name="B", host="b", port=1, username="u")
        s.add_all([a, b])
        s.flush()
        for inst in (a, b):
            for p in ("PkgOne", "PkgTwo"):
                s.add(Package(instance_id=inst.id, name=p, version="1.0", enabled=True))
        s.flush()
        mk_asset(s, a.id, "PkgOne", "orders.api:getOrder")
        mk_asset(s, a.id, "PkgOne", "orders.api:getOrderLines")
        mk_asset(s, a.id, "PkgOne", "orders.api.v2:getOrder", references_error="boom")
        mk_asset(s, a.id, "PkgOne", "orders:rootSvc", typ="javaService")
        mk_asset(s, a.id, "PkgTwo", "billing:getOrder", deprecated=True)
        mk_asset(s, a.id, "PkgTwo", "billing:my-flow:x", extraction_status="error")
        mk_asset(s, a.id, "PkgTwo", "billing:removedOne", removed_at=datetime.now(UTC))
        mk_asset(s, b.id, "PkgOne", "orders.api:getOrder")
        mk_asset(s, b.id, "PkgOne", "orders.api:Only_B%")
        s.commit()
        return {"a": a.id, "b": b.id}


# --------------------------------------------------------------- instances


def test_instance_crud(client, tmp_path):
    r = client.post("/api/instances", json=inst_body(tmp_path))
    assert r.status_code == 201, r.text
    out = r.json()
    assert set(out) == {"id", "name", "scan_config", "created_at", "updated_at"}
    iid = out["id"]
    assert client.get("/api/instances").json()[0]["id"] == iid
    r = client.put(f"/api/instances/{iid}", json=inst_body(tmp_path, name="renamed"))
    assert r.status_code == 200 and r.json()["name"] == "renamed"
    assert client.delete(f"/api/instances/{iid}").status_code == 204
    assert client.get(f"/api/instances/{iid}").status_code == 404


@pytest.mark.parametrize("body", [
    {"name": "  ", "scan_config": {"folder_path": "/x"}},
    {"name": "x", "scan_config": {}},
    {"name": "x", "scan_config": {"source": "folder", "folder_path": "   "}},
    {"name": "x"},
])
def test_instance_validation(client, body):
    assert client.post("/api/instances", json=body).status_code == 422


def test_instance_duplicate_name_and_404(client, tmp_path):
    assert client.post("/api/instances", json=inst_body(tmp_path)).status_code == 201
    assert client.post("/api/instances", json=inst_body(tmp_path)).status_code == 409
    assert client.put("/api/instances/nope", json=inst_body(tmp_path)).status_code == 404
    assert client.delete("/api/instances/nope").status_code == 404
    assert client.post("/api/instances/zzz/test").status_code == 404


# ------------------------------------------------------- packages / assets


def test_packages_pagination_and_coverage(client, seeded):
    r = client.get(f"/api/instances/{seeded['a']}/packages").json()
    assert r["total"] == 2 and [p["name"] for p in r["items"]] == ["PkgOne", "PkgTwo"]
    one, two = r["items"]
    assert one["asset_count"] == 4
    assert one["coverage"] == {"assets_total": 4, "assets_with_dependency_errors": 1, "ratio": 0.75}
    assert two["asset_count"] == 2  # removed row excluded
    p2 = client.get(f"/api/instances/{seeded['a']}/packages?limit=1&offset=1").json()
    assert p2["limit"] == 1 and p2["offset"] == 1 and [p["name"] for p in p2["items"]] == ["PkgTwo"]
    assert client.get(f"/api/instances/{seeded['a']}/packages?limit=501").status_code == 422
    assert client.get("/api/instances/nope/packages").status_code == 404


def test_tree_lazy_levels(client, seeded):
    base = f"/api/instances/{seeded['a']}/packages/PkgOne/tree"
    top = client.get(base).json()["nodes"]
    assert [(n["kind"], n["label"], n.get("child_count")) for n in top] == [("folder", "orders", 2)]
    lvl = client.get(base, params={"path": "orders"}).json()["nodes"]
    kinds = [(n["kind"], n["label"]) for n in lvl]
    assert kinds == [("folder", "api"), ("asset", "rootSvc")]
    assert lvl[0]["key"] == "orders.api" and lvl[0]["child_count"] == 3  # 2 assets + v2 folder
    lvl2 = client.get(base, params={"path": "orders.api"}).json()["nodes"]
    assert [(n["kind"], n["label"]) for n in lvl2] == [
        ("folder", "v2"), ("asset", "getOrder"), ("asset", "getOrderLines")]
    assert lvl2[1]["asset_id"] and lvl2[1]["asset_type"] == "flow"
    assert client.get(base, params={"path": "nonexistent"}).json()["nodes"] == []
    assert client.get(f"/api/instances/{seeded['a']}/packages/Nope/tree").status_code == 404


def test_assets_list_get_types_isolation(client, seeded):
    a, b = seeded["a"], seeded["b"]
    ra = client.get(f"/api/instances/{a}/assets").json()
    assert ra["total"] == 6  # removed excluded
    assert all(i["instance_id"] == a for i in ra["items"])
    rb = client.get(f"/api/instances/{b}/assets").json()
    assert rb["total"] == 2 and all(i["instance_id"] == b for i in rb["items"])
    f = client.get(f"/api/instances/{a}/assets", params={"package": "PkgOne", "type": "flow"}).json()
    assert f["total"] == 3
    types = client.get(f"/api/instances/{a}/asset-types").json()
    assert types[0] == {"asset_type": "flow", "count": 5}
    assert {"asset_type": "javaService", "count": 1} in types
    one = ra["items"][0]
    d = client.get(f"/api/assets/{one['id']}").json()
    assert d["raw"] == {"k": one["qualified_name"]} and d["id"] == one["id"]
    assert client.get("/api/assets/missing").status_code == 404
    pg = client.get(f"/api/instances/{a}/assets?limit=2&offset=4").json()
    assert len(pg["items"]) == 2 and pg["total"] == 6


def test_removed_asset_not_gettable(client, seeded):
    with client.app.state.session_factory() as s:
        rid = s.query(Asset).filter(Asset.removed_at.is_not(None)).one().id
    assert client.get(f"/api/assets/{rid}").status_code == 404


# ------------------------------------------------------------------ search


def search(client, **p):
    r = client.get("/api/search", params=p)
    assert r.status_code == 200, r.text
    return r.json()


def test_search_exact_name_ranked_first_and_prefix(client, seeded):
    r = search(client, q="getOrder", instance_id=seeded["a"])
    names = [i["qualified_name"] for i in r["items"]]
    assert names[0].endswith(":getOrder") and "orders.api:getOrderLines" in names
    assert names.index("orders.api:getOrderLines") > 2  # exact matches (3) first
    assert r["total"] == 4
    pre = search(client, q="getOrd", instance_id=seeded["a"])  # prefix
    assert pre["total"] == 4


def test_search_substring_trigram(client, seeded):
    r = search(client, q="rderLin", instance_id=seeded["a"])
    assert [i["name"] for i in r["items"]] == ["getOrderLines"]


def test_search_short_query_like_fallback(client, seeded):
    r = search(client, q="ro", instance_id=seeded["a"])
    assert any(i["name"] == "rootSvc" for i in r["items"])


def test_search_multi_instance_and_filters(client, seeded):
    allr = search(client, q="getOrder")
    assert {i["instance_id"] for i in allr["items"]} == {seeded["a"], seeded["b"]}
    assert search(client, q="getOrder", instance_id=seeded["b"])["total"] == 1
    assert search(client, q="getOrder", package="PkgTwo")["total"] == 1
    assert search(client, q="getOrder", deprecated="true")["total"] == 1
    assert search(client, q="getOrder", deprecated="false")["total"] == 4
    assert search(client, q="x", extraction_status="error")["total"] == 1
    assert search(client, q="getOrder", type="javaService")["total"] == 0
    assert search(client, q="removedOne")["total"] == 0


@pytest.mark.parametrize("q", [
    '"', "'", "foo:", ":", "-", "a-b", "NOT", "AND OR", "(", ")", "*", "**", 'a"b', "a:b:c",
    "name:getOrder", "^x", "x NEAR y", "%", "_", "\\", "'; DROP TABLE asset;--", "\x00", "  ",
    "getOrder*", "{x}", "+", "é", "日本",
])
def test_search_hostile_input_never_errors(client, seeded, q):
    r = client.get("/api/search", params={"q": q})
    assert r.status_code == 200
    assert client.get(f"/api/instances/{seeded['a']}/assets").json()["total"] == 6


def test_search_special_chars_literal(client, seeded):
    assert search(client, q="my-flow")["total"] == 1
    assert search(client, q="Only_B%")["total"] == 1
    assert search(client, q="%")["total"] == 1  # LIKE wildcards escaped


def test_search_empty_and_limits(client, seeded):
    assert search(client, q="")["items"] == []
    assert client.get("/api/search", params={"q": "get", "limit": 501}).status_code == 422
    r = search(client, q="get", limit=2, offset=1)
    assert len(r["items"]) == 2 and r["total"] >= 5


def test_search_falls_back_without_trigram_table(client, seeded):
    with client.app.state.engine.begin() as c:
        c.exec_driver_sql("DROP TABLE asset_fts_trigram")
    r = search(client, q="rderLin", instance_id=seeded["a"])
    assert [i["name"] for i in r["items"]] == ["getOrderLines"]


def test_null_scan_config_is_a_validation_error_not_a_crash(client, tmp_path):
    body = inst_body(tmp_path)
    body["scan_config"] = None
    assert client.post("/api/instances", json=body).status_code == 422


def test_assets_with_errors_filter(client, seeded):
    r = client.get(f"/api/instances/{seeded['a']}/assets?with_errors=true&limit=50")
    assert r.status_code == 200
    names = sorted(x["qualified_name"] for x in r.json()["items"])
    assert names == ["billing:my-flow:x", "orders.api.v2:getOrder"]  # removed asset excluded
    r = client.get(f"/api/instances/{seeded['a']}/assets?with_errors=true&package=PkgOne")
    assert [x["qualified_name"] for x in r.json()["items"]] == ["orders.api.v2:getOrder"]


def test_delete_instance_refused_while_a_scan_is_active(client, seeded):
    sf = client.app.state.session_factory

    def add_scan(iid, status):
        with sf() as s:
            scan = Scan(instance_id=iid, kind="full", status=status)
            s.add(scan)
            s.commit()
            return scan.id

    add_scan(seeded["b"], "running")  # another instance's scan does not block
    for status in ("queued", "running"):
        sid = add_scan(seeded["a"], status)
        r = client.delete(f"/api/instances/{seeded['a']}")
        assert r.status_code == 409 and "scan" in r.json()["detail"]
        assert client.get(f"/api/instances/{seeded['a']}").status_code == 200
        with sf() as s:
            s.get(Scan, sid).status = "succeeded"
            s.commit()
    assert client.delete(f"/api/instances/{seeded['a']}").status_code == 204


def test_tilde_in_folder_path_is_stored_expanded(client, tmp_path, monkeypatch):
    (tmp_path / "Packages").mkdir()
    (tmp_path / "Other").mkdir()
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))  # what Windows expands ~ from

    def stored(r):
        return Path(r.json()["scan_config"]["folder_path"])

    r = client.post("/api/instances", json=inst_body("~/Packages"))
    assert r.status_code == 201, r.text
    assert "~" not in r.json()["scan_config"]["folder_path"] and stored(r) == tmp_path / "Packages"
    r = client.put(f"/api/instances/{r.json()['id']}", json=inst_body("~/Other"))
    assert r.status_code == 200 and stored(r) == tmp_path / "Other"
    assert client.post("/api/instances", json=inst_body("~no-such-user-x/p", name="n")).status_code == 422
    monkeypatch.setenv("HOME", "//server/share")
    monkeypatch.setenv("USERPROFILE", r"\\server\share")
    r = client.post("/api/instances", json=inst_body("~/Packages", name="u"))
    assert r.status_code == 422 and "UNC" in r.json()["detail"]
