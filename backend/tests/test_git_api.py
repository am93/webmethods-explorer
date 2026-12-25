"""/api/instances/{iid}/git/*: status, commit list and the changed packages/entities graph (read-only)."""
from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path

import pytest
from dulwich.repo import Repo

from app.database.models import Asset, Dependency, IntegrationServerInstance, Package, Scan, utcnow
from app.services import git_changes as svc
from tests._gitrepo import RepoBuilder, snapshot

P = "is/Packages/"


def _instance(client, folder: Path, name: str = "G") -> str:
    r = client.post("/api/instances", json={"name": name, "scan_config": {"source": "folder",
                                                                          "folder_path": str(folder)}})
    assert r.status_code in (200, 201), r.text
    return r.json()["id"]


def _build(tmp_path: Path) -> tuple[RepoBuilder, Path]:
    b = RepoBuilder(tmp_path / "repo")
    b.commit("c1", {
        P + "PkgA/manifest.v3": b"<m/>",
        P + "PkgA/ns/a/one/node.ndf": b"<node>one</node>", P + "PkgA/ns/a/one/flow.xml": b"<flow/>",
        P + "PkgA/ns/a/two/node.ndf": b"<node>two</node>",
        P + "PkgA/ns/a/other/node.ndf": b"<node>other</node>",
        P + "PkgA/ns/a/mv/node.ndf": b"<node>moving</node>",
        P + "PkgB/manifest.v3": b"<m/>",
        P + "PkgB/ns/b/svc/node.ndf": b"<node>svc</node>", P + "PkgB/ns/b/svc/flow.xml": b"<flow/>",
        P + "PkgC/manifest.v3": b"<m/>",
        P + "PkgC/ns/c/z/node.ndf": b"<node>z</node>", P + "PkgC/ns/c/z/flow.xml": b"<flow/>",
        P + "PkgD/manifest.v3": b"<m/>",
        "README.md": b"x",
    }, t=1000, message=b"Initial import\n\nAll packages.\n")
    b.commit("c2", {
        P + "PkgA/ns/a/one/flow.xml": b"<flow>2</flow>",
        P + "PkgB/ns/b/svc/flow.xml": b"<flow>2</flow>",
        P + "PkgC/ns/c/z/flow.xml": b"<flow>2</flow>",
        P + "docs/readme.md": b"notes",
        "README.md": b"y",
    }, t=1100, message=b"TSK-1 change flows\n", author=b"Bob Builder <bob@example.com>")
    b.commit("s1", {P + "PkgC/ns/c/z/flow.xml": b"<flow>side</flow>"}, t=1150, branch=b"side",
             parents=["c2"], message=b"side work\n")
    b.commit("c3", {
        P + "PkgA/ns/a/two/node.ndf": None,
        P + "PkgB/ns/b/new/node.ndf": b"<node>new</node>",
        P + "PkgA/ns/a/mv/node.ndf": None, P + "PkgB/ns/b/mv/node.ndf": b"<node>moving</node>",
        P + "PkgD/pub/index.html": b"<html/>",
    }, t=1200, message=b"delete two, add new, move mv\n")
    b.commit("m1", {P + "PkgC/ns/c/z/flow.xml": b"<flow>side</flow>"}, t=1300, parents=["c3", "s1"], message=b"Merge branch side\n")
    b.repo.refs[b"refs/heads/main"] = b.shas["m1"].encode()
    folder = tmp_path / "repo" / "is" / "Packages"
    folder.mkdir(parents=True)
    return b, folder


def _seed(client, iid: str, scan_end: datetime | None = None, kind: str = "full") -> dict[str, str]:
    s = client.app.state.session_factory()
    ids: dict[str, str] = {}
    for p in ("PkgA", "PkgB", "PkgC"):
        s.add(Package(instance_id=iid, name=p))
    for name, pkg, ns in (("one", "PkgA", "a"), ("two", "PkgA", "a"), ("other", "PkgA", "a"),
                          ("mv", "PkgA", "a"), ("svc", "PkgB", "b"), ("z", "PkgC", "c")):
        a = Asset(instance_id=iid, package_name=pkg, qualified_name=f"{ns}:{name}", namespace_path=ns,
                  name=name, asset_type="flow")
        s.add(a)
        s.flush()
        ids[name] = a.id

    def dep(src, tgt, rel="invokes"):
        s.add(Dependency(instance_id=iid, source_asset_id=ids[src], target_asset_id=ids[tgt],
                         source_package="x", target_package="y", relationship_type=rel,
                         discovery_method="static", evidence_source="flow.xml", confidence="high",
                         resolution_status="resolved"))

    dep("one", "svc")
    dep("one", "svc", "references")
    dep("svc", "z")
    dep("one", "two")
    dep("one", "other")  # other never changes: never shown
    dep("z", "one", "references")
    s.add(Scan(instance_id=iid, kind=kind, status="succeeded", complete=True,
               ended_at=scan_end or utcnow()))
    s.commit()
    s.close()
    return ids


@pytest.fixture
def setup(client, tmp_path):
    b, folder = _build(tmp_path)
    b.close()
    iid = _instance(client, folder)
    ids = _seed(client, iid)
    return iid, b.shas, ids, tmp_path / "repo"


def _changes(client, iid, **params):
    r = client.get(f"/api/instances/{iid}/git/changes", params=params)
    assert r.status_code == 200, r.text
    return r.json()


# ------------------------------------------------------------------------------------------------ status


def test_status_repo(client, setup):
    iid, shas, _, _ = setup
    st = client.get(f"/api/instances/{iid}/git/status").json()
    assert st["is_repo"] and st["error"] is None
    assert st["head"] == shas["m1"] and st["branch"] == "main" and st["prefix"] == "is/Packages"
    assert st["single_package"] is None and st["last_scan"]["status"] == "succeeded"
    assert not st["shallow"] and st["warnings"] == []


def test_status_not_a_repo_and_not_folder(client, tmp_path):
    plain = tmp_path / "plain"
    plain.mkdir()
    iid = _instance(client, plain)
    st = client.get(f"/api/instances/{iid}/git/status")
    assert st.status_code == 200
    assert st.json()["is_repo"] is False and st.json()["error"] == "not_a_repo"
    assert [w["code"] for w in st.json()["warnings"]] == ["not_a_repo"]
    for path, params in (("commits", {}), ("changes", {"to": "HEAD"})):
        r = client.get(f"/api/instances/{iid}/git/{path}", params=params)
        assert r.status_code == 409 and "not inside a git repository" in r.json()["detail"]

    s = client.app.state.session_factory()
    fx = IntegrationServerInstance(name="fx", host="h", port=1, username="-",
                                   scan_config={"source": "fixture", "fixture_dir": str(plain)})
    s.add(fx)
    s.commit()
    fid = fx.id
    s.close()
    st = client.get(f"/api/instances/{fid}/git/status").json()
    assert st["is_repo"] is False and st["error"] == "not_folder_instance"
    assert client.get(f"/api/instances/{fid}/git/commits").status_code == 409
    assert client.get("/api/instances/nope/git/status").status_code == 404
    assert client.get("/api/instances/nope/git/changes", params={"to": "HEAD"}).status_code == 404


def test_status_warns_when_scan_older_than_head(client, tmp_path):
    b, folder = _build(tmp_path)
    b.close()
    iid = _instance(client, folder)
    _seed(client, iid, scan_end=datetime.fromtimestamp(500, UTC))
    st = client.get(f"/api/instances/{iid}/git/status").json()
    assert [w["code"] for w in st["warnings"]] == ["scan_may_be_stale"]


@pytest.mark.parametrize("kind", ["package", "code", "code_incremental", "incremental"])
def test_only_full_or_incremental_scans_clear_the_stale_warning(client, tmp_path, kind):
    b, folder = _build(tmp_path)
    b.close()
    iid = _instance(client, folder)
    _seed(client, iid, scan_end=datetime.fromtimestamp(500, UTC))
    s = client.app.state.session_factory()
    s.add(Scan(instance_id=iid, kind=kind, status="succeeded", ended_at=utcnow()))
    s.commit()
    s.close()
    for r in (client.get(f"/api/instances/{iid}/git/status").json(), _changes(client, iid, to="HEAD")):
        codes = [w["code"] for w in r["warnings"]]
        assert ("scan_may_be_stale" in codes) is (kind != "incremental")
        assert r["last_scan"]["kind"] == kind


def test_package_scan_only_is_not_no_scan_but_may_be_stale(client, tmp_path):
    b, folder = _build(tmp_path)
    b.close()
    iid = _instance(client, folder)
    _seed(client, iid, kind="package")
    for r in (client.get(f"/api/instances/{iid}/git/status").json(), _changes(client, iid, to="HEAD")):
        codes = [w["code"] for w in r["warnings"]]
        assert "scan_may_be_stale" in codes and "no_scan" not in codes
        assert r["last_scan"]["kind"] == "package"


# ------------------------------------------------------------------------------------------------ commits


def test_commits_list_paging_and_filters(client, setup):
    iid, shas, _, _ = setup
    url = f"/api/instances/{iid}/git/commits"
    page = client.get(url).json()
    assert [c["sha"] for c in page["items"]] == [shas[k] for k in ("m1", "c3", "s1", "c2", "c1")]
    m1 = page["items"][0]
    assert m1["is_merge"] and m1["parents"] == [shas["c3"], shas["s1"]] and m1["subject"] == "Merge branch side"
    c1 = page["items"][-1]
    assert c1["parents"] == [] and c1["body_first_line"] == "All packages." and c1["touches_folder"]
    assert page["total"] == 5 and not page["has_more"] and page["limit"] == 200

    p1 = client.get(url, params={"limit": 2}).json()
    assert len(p1["items"]) == 2 and p1["has_more"]
    p2 = client.get(url, params={"limit": 2, "after": p1["items"][-1]["sha"]}).json()
    assert p2["items"][0]["sha"] == shas["s1"] and p2["offset"] == 2
    assert [c["sha"] for c in client.get(url, params={"q": "tsk-1"}).json()["items"]] == [shas["c2"]]
    assert client.get(url, params={"author": "bob"}).json()["total"] == 1
    since = client.get(url, params={"since": "1970-01-01T00:20:00Z"}).json()  # 1200 s: c3 and m1
    assert [c["sha"] for c in since["items"]] == [shas["m1"], shas["c3"]]
    assert client.get(url, params={"limit": 0}).status_code == 422
    assert client.get(url, params={"after": "abcdef"}).status_code == 422


# ------------------------------------------------------------------------------------------------ changes


def test_single_commit_graph(client, setup):
    iid, shas, ids, _ = setup
    r = _changes(client, iid, to=shas["c2"])
    assert r["range"] == {"kind": "commit", "from_sha": None, "to_sha": shas["c2"], "base_sha": shas["c1"],
                          "linear": True}
    assert r["complete"] and not r["truncated"]
    assert [p["name"] for p in r["packages"]] == ["PkgA", "PkgB", "PkgC"]
    ents = {e["id"]: e for e in r["entities"]}
    assert set(ents) == {"ent:PkgA/a:one", "ent:PkgB/b:svc", "ent:PkgC/c:z"}
    one = ents["ent:PkgA/a:one"]
    assert one["asset_id"] == ids["one"] and one["state"] == "modified" and one["type"] == "flow"
    assert one["name"] == "one" and one["paths"] == ["PkgA/ns/a/one/flow.xml"] and not one["ghost"]
    pa = r["packages"][0]
    assert pa["id"] == "pkg:PkgA" and pa["entities"] == ["ent:PkgA/a:one"] and pa["change_count"] == 1
    assert not pa["package_level_change"] and pa["changed"]
    edges = {(e["source"], e["target"]): e for e in r["entity_edges"]}
    assert set(edges) == {("ent:PkgA/a:one", "ent:PkgB/b:svc"), ("ent:PkgB/b:svc", "ent:PkgC/c:z"),
                          ("ent:PkgC/c:z", "ent:PkgA/a:one")}  # one->other / one->two: not changed here
    assert edges[("ent:PkgA/a:one", "ent:PkgB/b:svc")]["count"] == 2
    assert edges[("ent:PkgA/a:one", "ent:PkgB/b:svc")]["relationship_types"] == ["invokes", "references"]
    assert {(e["source"], e["target"], e["count"]) for e in r["package_edges"]} == {
        ("pkg:PkgA", "pkg:PkgB", 1), ("pkg:PkgB", "pkg:PkgC", 1), ("pkg:PkgC", "pkg:PkgA", 1)}
    assert r["outside"] == {"count": 1, "sample": ["docs/readme.md"]}
    assert r["ghosts"] == [] and r["totals"]["files"] == 4 and r["last_scan"] is not None
    assert r["limits"]["max_entities"] == svc.MAX_ENTITIES


def test_merge_commit_compared_with_first_parent(client, setup):
    iid, shas, _, _ = setup
    r = _changes(client, iid, to=shas["m1"])
    assert r["range"]["base_sha"] == shas["c3"]
    assert [e["id"] for e in r["entities"]] == ["ent:PkgC/c:z"] and r["entity_edges"] == []


def test_range_both_orders_ghosts_renames_and_unscanned_package(client, setup):
    iid, shas, ids, _ = setup
    a = _changes(client, iid, **{"from": shas["c2"], "to": shas["c3"]})
    b = _changes(client, iid, **{"from": shas["c3"], "to": shas["c2"]})
    assert a == b
    assert a["range"] == {"kind": "range", "from_sha": shas["c2"], "to_sha": shas["c3"],
                          "base_sha": shas["c1"], "linear": True}
    ents = {e["id"]: e for e in a["entities"]}
    two = ents["ent:PkgA/a:two"]
    assert two["state"] == "deleted" and two["ghost"] and two["in_scan"]  # still alive in the last scan
    new = ents["ent:PkgB/b:new"]
    assert new["state"] == "added" and new["ghost"] and not new["in_scan"] and new["asset_id"] is None
    mv = ents["ent:PkgB/b:mv"]
    assert mv["state"] == "renamed" and mv["renamed_from"] == {"package": "PkgA", "qualified_name": "a:mv"}
    assert set(a["ghosts"]) == {"ent:PkgA/a:two", "ent:PkgB/b:new", "ent:PkgB/b:mv"}
    pkgs = {p["name"]: p for p in a["packages"]}
    assert pkgs["PkgA"]["renamed_away"] == ["a:mv"]
    assert pkgs["PkgA"]["change_count"] == pkgs["PkgA"]["entity_count"] + 1  # a:two + the moved a:mv
    # PkgD is not scanned and only pub/ changed: still a package because git has its manifest.v3
    assert pkgs["PkgD"]["package_level_change"] and pkgs["PkgD"]["paths"] == ["PkgD/pub/index.html"]
    assert not pkgs["PkgD"]["in_scan"] and pkgs["PkgD"]["entities"] == []
    assert ("ent:PkgA/a:one", "ent:PkgA/a:two") in {(e["source"], e["target"]) for e in a["entity_edges"]}
    # same-package edges stay at entity level
    assert all(e["source"] != e["target"] for e in a["package_edges"])
    same = _changes(client, iid, **{"from": shas["c2"], "to": shas["c2"]})
    assert same["range"]["kind"] == "commit" and same == _changes(client, iid, to=shas["c2"])


def test_range_not_linear_warns(client, setup):
    iid, shas, _, _ = setup
    r = _changes(client, iid, **{"from": shas["s1"], "to": shas["c3"]})
    assert not r["range"]["linear"] and "range_not_linear" in [w["code"] for w in r["warnings"]]
    assert r["range"]["from_sha"] == shas["s1"]  # listed after c3 (older committer date)


def test_bad_revisions(client, setup, tmp_path):
    iid, shas, _, repo_dir = setup
    url = f"/api/instances/{iid}/git/changes"
    assert client.get(url).status_code == 422  # to is required
    assert client.get(url, params={"to": "0" * 40}).status_code == 422
    assert client.get(url, params={"to": "not-a-sha"}).status_code == 422
    assert client.get(url, params={"to": "x" * 81}).status_code == 422
    b = RepoBuilder.__new__(RepoBuilder)  # an unreachable commit: exists, but not on the branch
    from dulwich.repo import Repo
    b.repo, b.state, b.shas = Repo(str(repo_dir)), {}, {}
    loose = b.commit("x", {"f": b"1"}, t=2000, parents=[], branch=None)
    b.close()
    assert client.get(url, params={"to": loose}).status_code == 200  # a single commit may be anywhere
    r = client.get(url, params={"from": loose, "to": shas["c2"]})
    assert r.status_code == 422 and "current branch" in r.json()["detail"]


def test_entity_cap(client, setup, monkeypatch):
    iid, shas, _, _ = setup
    monkeypatch.setattr(svc, "MAX_ENTITIES", 1)
    r = _changes(client, iid, to=shas["c2"])
    assert r["truncated"] and [e["id"] for e in r["entities"]] == ["ent:PkgA/a:one"]
    assert r["totals"]["entities"] == 3 and r["totals"]["entities_returned"] == 1
    assert {p["name"]: p["entity_count"] for p in r["packages"]} == {"PkgA": 1, "PkgB": 1, "PkgC": 1}
    assert r["packages"][1]["entities"] == [] and r["entity_edges"] == [] and r["package_edges"] == []
    assert "too_many_entities" in [w["code"] for w in r["warnings"]]


def test_no_scan_shows_ghosts_without_edges(client, tmp_path):
    b, folder = _build(tmp_path)
    b.close()
    iid = _instance(client, folder)
    r = _changes(client, iid, to=b.shas["c2"])
    assert r["last_scan"] is None and "no_scan" in [w["code"] for w in r["warnings"]]
    assert {e["id"] for e in r["entities"]} == {"ent:PkgA/a:one", "ent:PkgB/b:svc", "ent:PkgC/c:z"}
    assert all(e["ghost"] and e["type"] is None for e in r["entities"]) and r["entity_edges"] == []


def test_api_never_writes_to_the_repository(client, setup):
    iid, shas, _, repo_dir = setup
    before = snapshot(repo_dir)
    base = f"/api/instances/{iid}/git"
    client.get(base + "/status")
    client.get(base + "/commits", params={"q": "x"})
    client.get(base + "/changes", params={"to": shas["m1"]})
    client.get(base + "/changes", params={"from": shas["c1"], "to": "HEAD"})
    client.get(base + "/changes", params={"to": "0" * 40})
    assert snapshot(repo_dir) == before


# ------------------------------------------------------------------------------------------------ broken repositories, caps


@pytest.mark.parametrize("damage", ["config", "extension", "gitfile"])
def test_broken_repository_never_500(client, tmp_path, damage):
    b, folder = _build(tmp_path)
    b.close()
    git_dir = tmp_path / "repo" / ".git"
    if damage == "config":
        (git_dir / "config").write_text((git_dir / "config").read_text() + "[core\n secret /private/x\n")
        code = "unsupported_repo"
    elif damage == "extension":
        cfg = (git_dir / "config").read_text().replace("repositoryformatversion = 0",
                                                         "repositoryformatversion = 1")
        (git_dir / "config").write_text(cfg + "[extensions]\n\tsomethingNew = /private/x\n")
        code = "unsupported_repo"
    else:
        for p in sorted(git_dir.rglob("*"), reverse=True):
            p.unlink() if p.is_file() else p.rmdir()
        git_dir.rmdir()
        (tmp_path / "repo" / ".git").write_text("gitdir: /nonexistent/private/x\n")
        code = "not_a_repo"
    iid = _instance(client, folder)
    st = client.get(f"/api/instances/{iid}/git/status")
    assert st.status_code == 200
    body = st.json()
    assert body["is_repo"] is False and body["error"] == code and "private" not in body["message"]
    for path, params in (("commits", {}), ("changes", {"to": b.shas["c2"]}),
                         ("changes", {"from": b.shas["c1"], "to": b.shas["c2"]})):
        r = client.get(f"/api/instances/{iid}/git/{path}", params=params)
        assert r.status_code == 409, (path, r.text)
        assert "private" not in r.json()["detail"]


def test_changes_with_missing_objects(client, setup, monkeypatch):
    iid, shas, _, repo_dir = setup
    # a missing tree: the diff cannot be computed -> 200 with complete=false and a missing_objects warning
    tree = Repo(str(repo_dir))
    tid = tree.object_store[shas["c2"].encode()].tree.decode()
    tree.close()
    (repo_dir / ".git" / "objects" / tid[:2] / tid[2:]).unlink()
    r = _changes(client, iid, to=shas["c2"])
    assert r["complete"] is False and "missing_objects" in [w["code"] for w in r["warnings"]]
    assert r["entities"] == [] and r["packages"] == []
    # a MissingObjects error raised anywhere in the reader is a 409, never a 500
    from app.gitview import repo as gv

    def boom(self, *a, **k):
        raise gv.MissingObjects("A git object is not available locally.")

    monkeypatch.setattr(gv.GitRepository, "changed_range", boom)
    r = client.get(f"/api/instances/{iid}/git/changes", params={"from": shas["c1"], "to": shas["c3"]})
    assert r.status_code == 409 and r.json()["detail"] == "A git object is not available locally."


def test_edge_cap_and_package_edges_from_the_cut_list(client, setup, monkeypatch):
    iid, shas, _, _ = setup
    monkeypatch.setattr(svc, "MAX_ENTITY_EDGES", 1)
    r = _changes(client, iid, to=shas["c2"])
    assert r["truncated"] and "too_many_edges" in [w["code"] for w in r["warnings"]]
    assert [(e["source"], e["target"]) for e in r["entity_edges"]] == [("ent:PkgA/a:one", "ent:PkgB/b:svc")]
    # package edges only aggregate the returned entity edges (not PkgB->PkgC / PkgC->PkgA)
    assert [(e["source"], e["target"], e["count"]) for e in r["package_edges"]] == [("pkg:PkgA", "pkg:PkgB", 1)]
    assert len(r["entities"]) == 3  # entities are not cut by the edge cap
