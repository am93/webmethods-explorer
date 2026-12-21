"""Changed paths -> packages / entities (app.gitview.mapping): pure mapping, scan resolution, real git diff."""

from __future__ import annotations

from pathlib import Path

from app.database.models import Asset, Package, utcnow
from app.gitview import mapping as m
from app.gitview import repo as gv
from app.gitview.repo import ChangeSet, FileChange, GitWarning
from app.scanner.folder_source import asset_qualified_name
from tests._gitrepo import RepoBuilder

A, M, D = "added", "modified", "deleted"


def fc(path: str, status: str = M, old: str | None = "o", new: str | None = "n") -> FileChange:
    if status == A:
        old = None
    if status == D:
        new = None
    return FileChange(path, status, old, new)


def ents(mc: m.MappedChanges) -> dict[tuple[str, str], m.EntityChange]:
    return {(e.package, e.qualified_name): e for e in mc.entities}


def pkgs(mc: m.MappedChanges) -> dict[str, m.PackageChange]:
    return {p.name: p for p in mc.packages}


# ------------------------------------------------------------------------------------------------ paths


def test_asset_qualified_name_matches_scanner():
    assert asset_qualified_name(("a", "b", "svc")) == "a.b:svc"
    assert asset_qualified_name(("x",)) == "x"


def test_classify_basic_rules():
    c = m.classify_path
    assert c("PkgA/ns/a/b/svc/flow.xml") == m.PathTarget("entity", "PkgA", "a.b:svc", ("a", "b", "svc"), in_ns=True)
    assert c("PkgA/ns/a/b/svc/node.ndf").is_node
    assert c("PkgA/ns/x/node.ndf").key == "x"
    assert c("PkgA/ns/a/b/node.idf").kind == "package"
    assert c("PkgA/ns/readme.txt").kind == "package"
    assert c("PkgA/manifest.v3").is_manifest
    assert c("PkgA/pub/index.html").kind == "package"
    assert c("PkgA/code/classes/a/X.class").kind == "package"
    assert c("PkgA/ns/a/svc/node.ndf.BAK").kind == "ignored"
    assert c("README.md").kind == "outside"
    assert c("../x/y").kind == "outside"


def test_classify_java_rules():
    c = m.classify_path
    assert c("PkgA/code/source/a/b/Util.java") == m.PathTarget("java", "PkgA", "a.b.Util")
    assert c("PkgA/src/a/Util.JAVA").key == "a.Util"
    assert c("PkgA/ns/a/Util/Util.java").kind == "entity"  # below ns: part of the asset directory
    assert c("PkgA/code/.git/a/X.java").kind == "package"
    assert c("PkgA/node_modules/x/X.java").kind == "package"


def test_windows_separators_and_case():
    c = m.classify_path
    assert c("PkgA\\ns\\a\\svc\\flow.xml").key == "a:svc"
    assert c("PkgA/NS/a/svc/flow.xml").key == "a:svc"  # ns folder case-insensitive
    assert not c("PkgA/ns/a/svc/NODE.NDF").is_node  # file names exact, as the scanner
    assert not c("PkgA/Manifest.v3").is_manifest
    assert c(".\\PkgA\\manifest.v3").is_manifest


def test_single_package_mode(tmp_path):
    c = m.classify_path
    assert c("ns/a/svc/flow.xml", "MyPkg") == m.PathTarget("entity", "MyPkg", "a:svc", ("a", "svc"), in_ns=True)
    assert c("manifest.v3", "MyPkg").is_manifest
    assert c("README.md", "MyPkg").package == "MyPkg"
    (tmp_path / "MyPkg").mkdir()
    assert m.single_package_name(tmp_path / "MyPkg") is None
    (tmp_path / "MyPkg" / "manifest.v3").write_text("<Values/>")
    assert m.single_package_name(tmp_path / "MyPkg") == "MyPkg"


# ------------------------------------------------------------------------------------------------ mapping


def test_multiple_files_per_entity_and_states():
    mc = m.map_changes([
        fc("P/ns/a/svc/flow.xml"),
        fc("P/ns/a/svc/node.ndf"),
        fc("P/ns/a/new/node.ndf", A),
        fc("P/ns/a/new/flow.xml", A),
        fc("P/ns/a/old/node.ndf", D, old="x1"),
        fc("P/ns/a/onlyflow/flow.xml", D),
        fc("P/manifest.v3"),
        fc("P/ns/a/node.idf"),
        fc("P/x.bak"),
        fc("top.txt"),
    ])
    e = ents(mc)
    assert e[("P", "a:svc")].state == M and e[("P", "a:svc")].paths == ("P/ns/a/svc/flow.xml", "P/ns/a/svc/node.ndf")
    assert e[("P", "a:new")].state == A and e[("P", "a:new")].confirmed
    assert e[("P", "a:old")].state == D
    assert e[("P", "a:onlyflow")].state == M and not e[("P", "a:onlyflow")].confirmed
    p = pkgs(mc)["P"]
    assert p.state == M and p.paths == ("P/manifest.v3", "P/ns/a/node.idf") and p.entity_count == 4
    assert mc.ignored == ("P/x.bak",) and mc.outside == ("top.txt",)


def test_nested_assets_deepest_directory_wins():
    e = ents(m.map_changes([fc("P/ns/a/svc/node.ndf"), fc("P/ns/a/svc/sub/node.ndf"), fc("P/ns/a/svc/sub/flow.xml")]))
    assert set(e) == {("P", "a:svc"), ("P", "a.svc:sub")}
    assert len(e[("P", "a.svc:sub")].paths) == 2


def test_added_and_deleted_package():
    mc = m.map_changes([
        fc("New/manifest.v3", A), fc("New/ns/n/s/node.ndf", A),
        fc("Gone/manifest.v3", D), fc("Gone/ns/g/s/node.ndf", D, old="g1"), fc("Gone/pub/x.html", D),
    ])
    p = pkgs(mc)
    assert p["New"].state == A and p["Gone"].state == D
    assert ents(mc)[("Gone", "g:s")].state == D and ents(mc)[("New", "n:s")].state == A


def test_exact_rename_unique():
    mc = m.map_changes([
        fc("P/ns/a/one/node.ndf", D, old="blob1"), fc("P/ns/a/one/flow.xml", D),
        fc("P/ns/a/two/node.ndf", A, new="blob1"), fc("P/ns/a/two/flow.xml", A),
    ])
    e = ents(mc)
    assert set(e) == {("P", "a:two")}
    assert e[("P", "a:two")].state == m.RENAMED and e[("P", "a:two")].renamed_from == ("P", "a:one")
    assert len(e[("P", "a:two")].paths) == 4


def test_rename_ambiguous_stays_delete_and_add():
    two_added = m.map_changes([
        fc("P/ns/a/one/node.ndf", D, old="b"), fc("P/ns/a/two/node.ndf", A, new="b"),
        fc("P/ns/a/three/node.ndf", A, new="b"),
    ])
    assert {e.state for e in two_added.entities} == {D, A}
    two_deleted = m.map_changes([
        fc("P/ns/a/one/node.ndf", D, old="b"), fc("P/ns/a/x/node.ndf", D, old="b"),
        fc("P/ns/a/two/node.ndf", A, new="b"),
    ])
    assert sorted(e.state for e in two_deleted.entities) == [A, D, D]
    modified_same_sha = m.map_changes([fc("P/ns/a/one/node.ndf", M, old="b", new="c"), fc("P/ns/a/two/node.ndf", A, new="c")])
    assert sorted(e.state for e in modified_same_sha.entities) == [A, M]


def test_rename_across_packages():
    mc = m.map_changes([fc("P/ns/a/one/node.ndf", D, old="b"), fc("Q/ns/a/one/node.ndf", A, new="b")])
    assert ents(mc)[("Q", "a:one")].renamed_from == ("P", "a:one")
    assert pkgs(mc)["P"].renamed_away == ("a:one",) and pkgs(mc)["P"].entity_count == 0


def test_changeset_meta_is_kept():
    w = (GitWarning("too_many_changes", "cut"),)
    mc = m.map_changes(ChangeSet("a", "b", (fc("P/ns/a/s/node.ndf"),), complete=True, warnings=w, truncated=True))
    assert mc.truncated and mc.warnings == w and mc.complete


# ------------------------------------------------------------------------------------------------ resolve


def _sa(i, pkg, qn, typ="flow", removed=False):
    ns, _, name = qn.rpartition(":")
    return m.ScanAsset(i, pkg, qn, ns, name, typ, removed)


def test_resolve_scan_states_and_ghosts():
    idx = m.ScanIndex({"P": False}, [
        _sa("1", "P", "a:svc"), _sa("2", "P", "a:gone", removed=True), _sa("3", "P", "a:old"),
        _sa("4", "P", "a:svc", typ="java"),
    ])
    mc = m.resolve(m.map_changes([
        fc("P/ns/a/svc/flow.xml"), fc("P/ns/a/gone/node.ndf", D), fc("P/ns/a/old/node.ndf", D),
        fc("P/ns/a/fresh/node.ndf", A),
    ]), idx)
    e = ents(mc)
    assert e[("P", "a:svc")].asset_ids == ("1", "4") and e[("P", "a:svc")].in_scan
    assert e[("P", "a:gone")].state == D and e[("P", "a:gone")].removed_in_scan and not e[("P", "a:gone")].in_scan
    assert e[("P", "a:old")].state == D and e[("P", "a:old")].in_scan  # scan older than the deletion
    assert e[("P", "a:fresh")].state == A and not e[("P", "a:fresh")].in_scan  # ghost: not scanned yet
    assert pkgs(mc)["P"].in_scan


def test_resolve_stray_files_go_to_ancestor_or_package():
    idx = m.ScanIndex({"P": False}, [_sa("1", "P", "a:svc")])
    mc = m.resolve(m.map_changes([
        fc("P/ns/a/b/readme.txt"),  # a:b is a folder, not an asset
        fc("P/ns/a/svc/sub/extra.txt"),  # a.svc:sub is not an asset: belongs to a:svc
    ]), idx)
    assert set(ents(mc)) == {("P", "a:svc")}
    assert ents(mc)[("P", "a:svc")].paths == ("P/ns/a/svc/sub/extra.txt",)
    assert pkgs(mc)["P"].paths == ("P/ns/a/b/readme.txt",) and pkgs(mc)["P"].entity_count == 1


def test_resolve_stray_file_under_changed_asset():
    mc = m.resolve(m.map_changes([fc("P/ns/a/n/node.ndf", A), fc("P/ns/a/n/x/y.txt", A)]), m.ScanIndex({}, []))
    assert ents(mc)[("P", "a:n")].paths == ("P/ns/a/n/node.ndf", "P/ns/a/n/x/y.txt")


def test_resolve_case_insensitive_names():
    idx = m.ScanIndex({"PkgA": False}, [_sa("1", "PkgA", "a.B:svc")])
    mc = m.resolve(m.map_changes([fc("pkga/ns/a/b/SVC/flow.xml")]), idx)
    assert set(ents(mc)) == {("PkgA", "a.B:svc")} and set(pkgs(mc)) == {"PkgA"}
    ambiguous = m.ScanIndex({"P": False}, [_sa("1", "P", "a:Svc"), _sa("2", "P", "a:SVC")])
    mc = m.resolve(m.map_changes([fc("P/ns/a/svc/flow.xml")]), ambiguous)
    assert mc.entities == () and pkgs(mc)["P"].paths == ("P/ns/a/svc/flow.xml",)


def test_resolve_java_owners():
    idx = m.ScanIndex({"P": False}, [
        m.ScanAsset("1", "P", "a.b.Util:one", "a.b.Util", "one", "java", False),
        m.ScanAsset("2", "P", "a.b.Util:two", "a.b.Util", "two", "java", False),
        m.ScanAsset("3", "P", "a.b.Util:doc", "a.b.Util", "doc", "record", False),
        m.ScanAsset("4", "P", "c.Other:x", "c.Other", "x", "unknownType", False),
    ])
    mc = m.resolve(m.map_changes([
        fc("P/code/source/a/b/Util.java"), fc("P/code/source/c/Other.java"), fc("P/code/source/z/None.java"),
    ]), idx)
    e = ents(mc)
    assert set(e) == {("P", "a.b.Util:one"), ("P", "a.b.Util:two"), ("P", "c.Other:x")}  # untyped fallback
    assert e[("P", "a.b.Util:one")].from_java and e[("P", "a.b.Util:one")].paths == ("P/code/source/a/b/Util.java",)
    assert pkgs(mc)["P"].paths == ("P/code/source/z/None.java",) and mc.java == ()


def test_resolve_java_merges_with_entity_change():
    idx = m.ScanIndex({"P": False}, [m.ScanAsset("1", "P", "a.U:s", "a.U", "s", "java", False)])
    mc = m.resolve(m.map_changes([fc("P/ns/a/U/s/node.ndf"), fc("P/code/source/a/U.java")]), idx)
    (e,) = mc.entities
    assert e.from_java and e.confirmed and len(e.paths) == 2


def test_resolve_unknown_top_folder_is_not_a_package():
    idx = m.ScanIndex({"P": False}, [])
    mc = m.resolve(m.map_changes([fc("docs/readme.md"), fc("P/pub/x.html"), fc("New/manifest.v3", A)]), idx)
    assert set(pkgs(mc)) == {"P", "New"} and mc.outside == ("docs/readme.md",)
    single = m.resolve(m.map_changes([fc("docs/readme.md")], "Solo"), m.ScanIndex({}, []), "Solo")
    assert set(pkgs(single)) == {"Solo"}


def test_resolve_removed_package():
    idx = m.ScanIndex({"Gone": True}, [_sa("1", "Gone", "g:s", removed=True)])
    mc = m.resolve(m.map_changes([fc("Gone/manifest.v3", D), fc("Gone/ns/g/s/node.ndf", D)]), idx)
    p = pkgs(mc)["Gone"]
    assert p.state == D and p.removed_in_scan and not p.in_scan
    assert ents(mc)[("Gone", "g:s")].removed_in_scan and ents(mc)[("Gone", "g:s")].asset_ids == ("1",)


def test_resolve_renamed_entity():
    idx = m.ScanIndex({"P": False}, [_sa("1", "P", "a:two"), _sa("0", "P", "a:one", removed=True)])
    mc = m.resolve(m.map_changes([fc("P/ns/a/one/node.ndf", D, old="b"), fc("P/ns/a/two/node.ndf", A, new="b")]), idx)
    (e,) = mc.entities
    assert e.qualified_name == "a:two" and e.state == m.RENAMED and e.renamed_from == ("P", "a:one") and e.in_scan


# ------------------------------------------------------------------------------------------------ database


def test_load_scan_index(client):
    s = client.app.state.session_factory()
    r = client.post("/api/instances", json={"name": "I", "scan_config": {"source": "folder",
                                                                         "folder_path": str(client.app.state.paths.data)}})
    iid = r.json()["id"]
    s.add_all([
        Package(instance_id=iid, name="PkgA"), Package(instance_id=iid, name="Old", removed_at=utcnow()),
        Asset(instance_id=iid, package_name="PkgA", qualified_name="a:s", namespace_path="a", name="s", asset_type="flow"),
        Asset(instance_id=iid, package_name="PkgA", qualified_name="a:r", namespace_path="a", name="r", asset_type="flow",
              removed_at=utcnow()),
        Asset(instance_id=iid, package_name="Other", qualified_name="o:x", namespace_path="o", name="x", asset_type="flow"),
    ])
    s.commit()
    mapped = m.map_changes([fc("pkga/ns/a/s/flow.xml"), fc("pkga/ns/a/r/node.ndf", D)])
    idx = m.load_scan_index(s, iid, mapped)
    assert idx.packages == {"PkgA": False, "Old": True}
    assert {a.qualified_name for a in idx.assets} == {"a:s", "a:r"}  # only changed packages are loaded
    e = ents(m.resolve(mapped, idx))
    assert e[("PkgA", "a:s")].in_scan and e[("PkgA", "a:r")].removed_in_scan
    s.close()


# ------------------------------------------------------------------------------------------------ real repo

P = "is/Packages/"


def test_end_to_end_with_git_reader(tmp_path: Path):
    b = RepoBuilder(tmp_path / "repo")
    b.commit("c1", {
        P + "PkgA/manifest.v3": b"<m/>",
        P + "PkgA/ns/a/one/node.ndf": b"<node>same</node>",
        P + "PkgA/ns/a/one/flow.xml": b"<flow/>",
        P + "PkgA/ns/a/keep/node.ndf": b"<node>keep</node>",
        P + "PkgA/code/source/a/Util.java": b"class Util {}",
        "README.md": b"x",
    }, t=1000)
    b.commit("c2", {
        P + "PkgA/ns/a/one/node.ndf": None, P + "PkgA/ns/a/one/flow.xml": None,
        P + "PkgA/ns/a/moved/node.ndf": b"<node>same</node>", P + "PkgA/ns/a/moved/flow.xml": b"<flow/>",
        P + "PkgA/ns/a/keep/flow.xml": b"<flow>2</flow>",
        P + "PkgA/code/source/a/Util.java": b"class Util { int x; }",
        P + "PkgB/manifest.v3": b"<m/>", P + "PkgB/ns/b/s/node.ndf": b"<node>b</node>",
        P + "PkgA/ns/a/keep/node.ndf.bak": b"old",
        "README.md": b"y",
    }, t=1100)
    (tmp_path / "repo" / "is" / "Packages").mkdir(parents=True)
    b.close()
    folder = tmp_path / "repo" / "is" / "Packages"
    with gv.open_repository(folder) as r:
        cs = r.changed_paths(b.shas["c1"], b.shas["c2"])
    idx = m.ScanIndex({"PkgA": False}, [
        _sa("k", "PkgA", "a:keep"), _sa("mv", "PkgA", "a:moved"),
        m.ScanAsset("u", "PkgA", "a.Util:run", "a.Util", "run", "java", False),
    ])
    mc = m.resolve(m.map_changes(cs, m.single_package_name(folder)), idx)
    e = ents(mc)
    assert e[("PkgA", "a:moved")].state == m.RENAMED and e[("PkgA", "a:moved")].renamed_from == ("PkgA", "a:one")
    assert e[("PkgA", "a:keep")].state == M and e[("PkgA", "a:keep")].in_scan
    assert e[("PkgA", "a.Util:run")].from_java
    assert e[("PkgB", "b:s")].state == A and not e[("PkgB", "b:s")].in_scan
    assert pkgs(mc)["PkgB"].state == A and pkgs(mc)["PkgA"].state == M
    assert mc.ignored == ("PkgA/ns/a/keep/node.ndf.bak",) and mc.outside == ()


def test_resolve_ghost_via_git_node_file():
    seen: list[str] = []

    def in_git(path: str) -> bool:
        seen.append(path)
        return path in {"P/ns/a/Gone/node.ndf", "P/ns/a/parent/node.ndf"}

    mc = m.resolve(m.map_changes([
        fc("P/ns/a/Gone/flow.xml"),  # asset not in the scan, but its node.ndf is in git: ghost
        fc("P/ns/a/folder/readme.txt"),  # plain folder: package-level
        fc("P/ns/a/parent/sub/x.txt"),  # sub is no asset, parent (in git only) is
    ]), m.ScanIndex({"P": False}, []), is_asset_file=in_git)
    e = ents(mc)
    assert set(e) == {("P", "a:Gone"), ("P", "a:parent")}
    assert e[("P", "a:Gone")].state == M and not e[("P", "a:Gone")].in_scan
    assert e[("P", "a:parent")].paths == ("P/ns/a/parent/sub/x.txt",)
    assert pkgs(mc)["P"].paths == ("P/ns/a/folder/readme.txt",)
    assert "P/ns/a/parent/sub/node.ndf" in seen  # deepest directory first


def test_git_flow_only_change_of_unscanned_asset_is_a_ghost(tmp_path: Path):
    b = RepoBuilder(tmp_path / "repo")
    b.commit("c1", {"PkgA/manifest.v3": b"<m/>", "PkgA/ns/a/svc/node.ndf": b"<n/>",
                    "PkgA/ns/a/svc/flow.xml": b"1", "PkgA/ns/a/readme.txt": b"r"}, t=1000)
    b.commit("c2", {"PkgA/ns/a/svc/flow.xml": b"2", "PkgA/ns/a/readme.txt": b"r2"}, t=1100)
    b.close()
    with gv.open_repository(tmp_path / "repo") as r:
        cs = r.changed_paths(None, b.shas["c2"])
        assert r.has_file(b.shas["c2"], "PkgA/ns/a/svc/node.ndf")
        assert not r.has_file(b.shas["c2"], "PkgA/ns/a/svc")  # a directory
        assert not r.has_file(b.shas["c2"], "pkga/ns/a/svc/node.ndf")  # exact case
        assert not r.has_file("0" * 40, "PkgA/manifest.v3")
        assert not r.has_file("zz", "PkgA/manifest.v3")

        def in_git(path: str) -> bool:
            return any(r.has_file(c, path) for c in (cs.to_sha, cs.from_sha) if c is not None)

        mc = m.resolve(m.map_changes(cs), m.ScanIndex({"PkgA": False}, []), is_asset_file=in_git)
    assert set(ents(mc)) == {("PkgA", "a:svc")} and not mc.entities[0].in_scan
    assert pkgs(mc)["PkgA"].paths == ("PkgA/ns/a/readme.txt",)


def test_resolve_is_package_keeps_unscanned_package():
    asked: list[str] = []

    def is_package(name: str) -> bool:
        asked.append(name)
        return name == "Real"

    idx = m.ScanIndex({}, [])
    mc = m.resolve(m.map_changes([fc("Real/pub/x.html"), fc("docs/readme.md")]), idx, is_package=is_package)
    assert set(pkgs(mc)) == {"Real"} and mc.outside == ("docs/readme.md",)
    assert sorted(asked) == ["Real", "docs"]


def test_resolve_renamed_away_is_package_evidence():
    # an unscanned package whose only change is an entity moved (exact rename) to another package
    idx = m.ScanIndex({}, [])
    mapped = m.map_changes([
        fc("Old/ns/a/s/node.ndf", D, old="blob1"), fc("New/ns/a/s/node.ndf", A, new="blob1"),
    ])
    assert pkgs(mapped)["Old"].renamed_away == ("a:s",)
    mc = m.resolve(mapped, idx)
    assert pkgs(mc)["Old"].renamed_away == ("a:s",) and mc.outside == ()
    assert ents(mc)[("New", "a:s")].renamed_from == ("Old", "a:s")
