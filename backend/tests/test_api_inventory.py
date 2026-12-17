import logging
from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient

from app.api import assets, instances, packages
from app.api import search as search_api
from app.api.deps import ConnectionTarget, TestResult, TestStep
from app.database.models import Asset, IntegrationServerInstance, Package
from app.main import create_app
from app.services.credentials import InMemoryCredentialStore

SECRET = "s3cr3t-P@ssw0rd!"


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


@pytest.fixture
def store(client):
    st = InMemoryCredentialStore()
    client.app.state.credential_store = st
    return st


def inst_body(**kw):
    b = {"name": "dev", "host": "is.example.com", "port": 5555, "protocol": "https",
         "username": "Administrator", "password": SECRET}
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


def test_instance_crud_never_returns_or_persists_password(client, store, caplog):
    caplog.set_level(logging.DEBUG)
    r = client.post("/api/instances", json=inst_body())
    assert r.status_code == 201, r.text
    out = r.json()
    assert out["has_credentials"] is True and SECRET not in r.text and "password" not in out
    assert "credential_ref" not in out
    iid = out["id"]
    assert store.secrets[iid] == SECRET
    assert SECRET not in client.get("/api/instances").text
    assert SECRET not in client.get(f"/api/instances/{iid}").text
    # not in SQLite
    with client.app.state.session_factory() as s:
        row = s.get(IntegrationServerInstance, iid)
        assert SECRET not in (row.credential_ref or "")
        assert SECRET not in repr(vars(row))
    # update without password keeps credentials, changes fields
    r = client.put(f"/api/instances/{iid}", json=inst_body(password=None, port=8080))
    assert r.status_code == 200 and r.json()["port"] == 8080 and r.json()["has_credentials"]
    assert store.secrets[iid] == SECRET
    assert client.delete(f"/api/instances/{iid}").status_code == 204
    assert iid not in store.secrets
    assert client.get(f"/api/instances/{iid}").status_code == 404
    assert SECRET not in caplog.text


@pytest.mark.parametrize("patch", [
    {"port": 0}, {"port": 70000}, {"protocol": "ftp"}, {"host": "http://x"}, {"host": "a b"},
    {"host": "x/y"}, {"name": "  "}, {"timeout_s": 0}, {"credential_env": "1BAD"},
])
def test_instance_validation(client, store, patch):
    assert client.post("/api/instances", json=inst_body(**patch)).status_code == 422


def test_instance_duplicate_name_and_404(client, store):
    assert client.post("/api/instances", json=inst_body()).status_code == 201
    assert client.post("/api/instances", json=inst_body()).status_code == 409
    assert client.put("/api/instances/nope", json=inst_body()).status_code == 404
    assert client.delete("/api/instances/nope").status_code == 404


def test_env_credential_fallback_and_no_keyring(client, monkeypatch):
    client.app.state.credential_store = InMemoryCredentialStore(available=False)
    r = client.post("/api/instances", json=inst_body(name="nokr"))
    assert r.status_code == 503 and SECRET not in r.text
    r = client.post("/api/instances", json=inst_body(name="env", password=None,
                                                     credential_env="WM_PW"))
    assert r.status_code == 201 and r.json()["has_credentials"] is True
    assert client.app.state.credential_store.resolve("env:WM_PW") is None
    monkeypatch.setenv("WM_PW", "fromenv")
    assert client.app.state.credential_store.resolve("env:WM_PW") == "fromenv"


def test_connection_test_default_and_injected(client, store):
    iid = client.post("/api/instances", json=inst_body()).json()["id"]
    if hasattr(client.app.state, "connection_tester"):
        del client.app.state.connection_tester  # exercise the no-tester fallback
    r = client.post(f"/api/instances/{iid}/test").json()
    assert r["ok"] is False and "not available" in r["steps"][0]["detail"]

    seen = []

    class T:
        def test(self, target: ConnectionTarget):
            seen.append(target)
            return TestResult(ok=True, steps=[TestStep(name="login", ok=True)],
                              server_version="11.1")

    client.app.state.connection_tester = T()
    r = client.post(f"/api/instances/{iid}/test").json()
    assert r["ok"] and r["server_version"] == "11.1"
    assert seen[0].password == SECRET and SECRET not in repr(seen[0])
    assert client.post("/api/instances/zzz/test").status_code == 404

    class Boom:
        def test(self, target):
            raise RuntimeError(SECRET)

    client.app.state.connection_tester = Boom()
    r = client.post(f"/api/instances/{iid}/test")
    assert r.status_code == 200 and r.json()["ok"] is False and SECRET not in r.text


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


def test_null_scan_config_is_accepted_as_empty(client, store):
    body = inst_body()
    body["scan_config"] = None
    r = client.post("/api/instances", json=body)
    assert r.status_code in (200, 201), r.text
    assert r.json()["scan_config"] == {}
