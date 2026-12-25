"""Regression tests for the backend QA findings (local-folder scope)."""
from __future__ import annotations

import os
import shutil
import sys

import pytest
from sqlalchemy import select, update
from test_folder_source import flow_node, flow_xml, manifest, w

from app.database.database import create_db_engine, make_session_factory, run_migrations
from app.database.models import Asset, Dependency, IntegrationServerInstance, Package, Scan
from app.scanner.folder_source import FolderInventorySource
from app.scanner.inventory_source import SourceError
from app.services.scan_service import ScanManager, _recover_interrupted, default_source_factory


class _App:
    class state:  # noqa: N801
        credential_store = None


def setup_db(tmp_path, root, **cfg):
    engine = create_db_engine(tmp_path / "t.db")
    run_migrations(engine)
    sf = make_session_factory(engine)
    with sf() as s, s.begin():
        i = IntegrationServerInstance(name="F", host="local", port=1, username="-",
                                      scan_config={"source": "folder", "folder_path": str(root), **cfg})
        s.add(i)
        s.flush()
        iid = i.id
    return engine, sf, iid, ScanManager(sf, default_source_factory(_App()), backoff_s=0)


async def run(mgr, sf, iid, kind="full"):
    sid = await mgr.start(iid, kind, None)
    await mgr.wait(sid)
    with sf() as s:
        return s.get(Scan, sid)


def mkpkg(root, name, assets: dict[str, list[str]]):
    """assets: 'a.b:svc' -> services it invokes."""
    w(root / name / "manifest.v3", manifest())
    for qn, calls in assets.items():
        ns, _, leaf = qn.partition(":")
        d = root / name / "ns" / ns.replace(".", "/") / leaf
        w(d / "node.ndf", flow_node())
        w(d / "flow.xml", flow_xml(*calls))


@pytest.mark.skipif(sys.platform == "win32" or os.geteuid() == 0, reason="needs POSIX permissions")
async def test_unreadable_directory_is_a_partial_scan_and_removes_nothing(tmp_path):
    root = tmp_path / "P"
    mkpkg(root, "pkg", {"p.q:svc1": [], "p.r:svc2": []})
    engine, sf, iid, mgr = setup_db(tmp_path, root)
    assert (await run(mgr, sf, iid)).status == "succeeded"
    locked = root / "pkg/ns/p/q"
    locked.chmod(0)
    try:
        scan = await run(mgr, sf, iid)
    finally:
        locked.chmod(0o755)
    assert scan.status in ("failed", "partial") and scan.complete is False
    with sf() as s:
        live = list(s.scalars(select(Asset.qualified_name).where(Asset.removed_at.is_(None))))
    assert sorted(live) == ["p.q:svc1", "p.r:svc2"]
    engine.dispose()


async def test_removed_asset_edges_become_unresolved(tmp_path):
    root = tmp_path / "P"
    mkpkg(root, "pkgA", {"x:svcA": ["y:svcB"]})
    mkpkg(root, "pkgB", {"y:svcB": []})
    engine, sf, iid, mgr = setup_db(tmp_path, root)
    await run(mgr, sf, iid)
    shutil.rmtree(root / "pkgB")
    scan = await run(mgr, sf, iid)
    assert scan.status == "succeeded" and scan.assets_removed == 1
    with sf() as s:
        deps = list(s.scalars(select(Dependency)))
    assert len(deps) == 1
    assert deps[0].target_asset_id is None and deps[0].resolution_status == "unresolved"
    assert deps[0].target_ref == "y:svcB"
    engine.dispose()


def _trigger(root, pkg, ns, target):
    w(root / pkg / "ns" / ns / "trg" / "node.ndf",
      f'<Values version="2.0"><value name="node_type">trigger</value><value name="svc">{target}</value></Values>')


def _edges_from(sf, qualified_name):
    """(target package, status, method, file) of every edge leaving the asset."""
    with sf() as s:
        rows = s.execute(select(Dependency, Asset).join(Asset, Asset.id == Dependency.source_asset_id)
                         .where(Asset.qualified_name == qualified_name, Asset.removed_at.is_(None))).all()
        out = []
        for d, _ in rows:
            t = s.get(Asset, d.target_asset_id) if d.target_asset_id else None
            assert t is None or t.removed_at is None
            out.append((t and t.package_name, d.resolution_status, d.discovery_method, (d.evidence or {}).get("file")))
    return out


def _move_entity(root):
    mkpkg(root, "D", {})
    (root / "D/ns").mkdir()
    shutil.move(root / "A/ns/m", root / "D/ns/m")


def _rename_package(root):
    shutil.move(root / "A", root / "D")


@pytest.mark.parametrize("move", [_move_entity, _rename_package])
async def test_moved_target_is_resolved_by_one_full_scan(tmp_path, move):
    root = tmp_path / "P"
    mkpkg(root, "A", {"m.x:svc": [], "a.y:caller": ["m.x:svc"]})
    mkpkg(root, "C", {"c.z:caller": ["m.x:svc"]})
    engine, sf, iid, mgr = setup_db(tmp_path, root)
    await run(mgr, sf, iid)
    move(root)
    scan = await run(mgr, sf, iid)
    assert scan.status == "succeeded" and scan.unresolved_references == 0
    for caller in ("a.y:caller", "c.z:caller"):
        assert _edges_from(sf, caller) == [("D", "resolved", "static", None)], caller
    engine.dispose()


async def test_moved_target_is_resolved_for_code_analysis_references(tmp_path):
    root = tmp_path / "P"
    mkpkg(root, "A", {"m.x:svc": []})
    _trigger(root, "A", "a", "m.x:svc")
    mkpkg(root, "C", {})
    _trigger(root, "C", "c", "m.x:svc")
    engine, sf, iid, mgr = setup_db(tmp_path, root, analyze_code=True)
    await run(mgr, sf, iid)
    _move_entity(root)
    await run(mgr, sf, iid)
    for src in ("a:trg", "c:trg"):
        [(pkg, status, method, file)] = _edges_from(sf, src)
        assert (pkg, status, method) == ("D", "resolved", "inferred"), src
        assert file, src
    engine.dispose()


async def test_moved_target_keeps_edges_of_an_earlier_code_scan(tmp_path):
    root = tmp_path / "P"
    mkpkg(root, "A", {"m.x:svc": []})
    mkpkg(root, "C", {})
    _trigger(root, "C", "c", "m.x:svc")
    engine, sf, iid, mgr = setup_db(tmp_path, root)  # analyze_code off
    await run(mgr, sf, iid)
    await run(mgr, sf, iid, "code")
    _move_entity(root)
    await run(mgr, sf, iid)
    [(pkg, status, method, file)] = _edges_from(sf, "c:trg")
    assert (pkg, status, method) == ("D", "resolved", "inferred") and file
    engine.dispose()


async def test_reresolved_edges_keep_static_evidence(tmp_path):
    root = tmp_path / "P"
    mkpkg(root, "pkgA", {"x:svcA": ["y:svcB"]})
    engine, sf, iid, mgr = setup_db(tmp_path, root)
    await run(mgr, sf, iid)
    mkpkg(root, "pkgB", {"y:svcB": []})
    await run(mgr, sf, iid, "incremental")
    with sf() as s:
        d = s.scalars(select(Dependency).where(Dependency.resolution_status == "resolved")).one()
    assert (d.discovery_method, d.confidence) == ("static", "static")
    engine.dispose()


async def test_excluded_package_is_not_marked_removed(tmp_path):
    root = tmp_path / "P"
    mkpkg(root, "keep", {"k:svc": []})
    mkpkg(root, "skip", {"s:svc": []})
    engine, sf, iid, mgr = setup_db(tmp_path, root)
    await run(mgr, sf, iid)
    with sf() as s, s.begin():
        s.execute(update(IntegrationServerInstance).values(
            scan_config={"source": "folder", "folder_path": str(root), "packages_exclude": ["skip"]}))
    scan = await run(mgr, sf, iid)
    assert scan.assets_removed == 0
    with sf() as s:
        assert s.scalar(select(Asset).where(Asset.package_name == "skip")).removed_at is None
        assert s.scalar(select(Package).where(Package.name == "skip")).removed_at is None
    engine.dispose()


async def test_interrupted_scan_forces_dependency_refresh_next_time(tmp_path):
    root = tmp_path / "P"
    mkpkg(root, "pkgA", {"x:svcA": ["x:svcB"], "x:svcB": []})
    engine, sf, iid, mgr = setup_db(tmp_path, root)
    await run(mgr, sf, iid)
    with sf() as s, s.begin():  # simulate: crash after assets were committed but before dependencies
        s.execute(update(Dependency.__table__).values(id=Dependency.id).where(False))
        for d in s.scalars(select(Dependency)):
            s.delete(d)
        s.add(Scan(instance_id=iid, kind="full", status="running"))
    assert _recover_interrupted(sf) == 1
    scan = await run(mgr, sf, iid, "incremental")
    assert scan.status == "succeeded" and scan.dependencies_discovered == 1
    with sf() as s:
        assert len(list(s.scalars(select(Dependency)))) == 1
    engine.dispose()


def test_symlinked_node_file_is_not_followed(tmp_path):
    outside = tmp_path / "secret.xml"
    w(outside, '<Values version="2.0"><value name="svc_type">SECRETVALUE</value></Values>')
    root = tmp_path / "P"
    w(root / "pkg/manifest.v3", manifest())
    d = root / "pkg/ns/a/s"
    d.mkdir(parents=True)
    try:
        (d / "node.ndf").symlink_to(outside)
    except OSError:
        pytest.skip("symlinks unavailable")
    src = FolderInventorySource(root)

    async def go():
        pkgs = await src.list_packages()
        return await src.list_package_assets(pkgs[0].name, set())

    import asyncio
    assets = asyncio.run(go())
    assert all("SECRETVALUE" not in str(a.raw) and a.asset_type != "SECRETVALUE" for a in assets)


def test_symlinked_ns_root_is_refused(tmp_path):
    real = tmp_path / "elsewhere"
    (real / "a/s").mkdir(parents=True)
    w(real / "a/s/node.ndf", flow_node())
    root = tmp_path / "P"
    w(root / "pkg/manifest.v3", manifest())
    try:
        (root / "pkg/ns").symlink_to(real, target_is_directory=True)
    except OSError:
        pytest.skip("symlinks unavailable")
    src = FolderInventorySource(root)

    import asyncio

    async def go():
        pkgs = await src.list_packages()
        return await src.list_package_assets(pkgs[0].name, set())

    with pytest.raises(SourceError):
        asyncio.run(go())


def test_utf16_doctype_is_refused(tmp_path):
    from app.scanner.folder_source import _has_dtd

    xml = '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "bbbb">]><Values><value name="svc_type">&a;</value></Values>'
    assert _has_dtd(xml.encode("utf-16"))
    assert _has_dtd(xml.encode("utf-16-le"))
    assert not _has_dtd(b'<Values><value name="svc_type">flow</value></Values>')


def test_search_with_nul_does_not_match_everything(client):
    r = client.get("/api/search", params={"q": "a\x00"})
    assert r.status_code in (200, 422)
    if r.status_code == 200:
        assert r.json()["total"] == 0


async def test_code_analysis_finds_java_and_adapter_references(tmp_path):
    root = tmp_path / "P"
    mkpkg(root, "Core", {"util.log:write": []})
    w(root / "App/manifest.v3", manifest())
    # java service container "app.Util" with two services, source in code/source/app/Util.java
    for svc in ("run", "other"):
        w(root / f"App/ns/app/Util/{svc}/node.ndf",
          '<Values version="2.0"><value name="svc_type">java</value></Values>')
    java = root / "App/code/source/app/Util.java"
    java.parent.mkdir(parents=True)
    java.write_text('class Util { void f() throws Exception {\n'
                    '  Service.doInvoke("util.log", "write", in);\n'
                    '  String ghost = "nope.x:missing"; } }', encoding="utf-8")
    # trigger-like asset mentioning a service in its node file
    w(root / "App/ns/app/trg/node.ndf",
      '<Values version="2.0"><value name="node_type">trigger</value>'
      '<value name="svc">util.log:write</value></Values>')
    engine, sf, iid, mgr = setup_db(tmp_path, root, analyze_code=True)
    scan = await run(mgr, sf, iid)
    assert scan.status == "succeeded"
    with sf() as s:
        deps = list(s.scalars(select(Dependency).where(Dependency.discovery_method == "inferred")))
        by_src = {(d.source_package, d.relationship_type): d for d in deps}
        assert {d.target_asset_id is not None for d in deps} == {True}
        assert len(deps) == 3  # run, other (java) + trigger (node file)
        assert ("App", "invokes") in by_src and ("App", "references") in by_src
        assert all(d.evidence_source == "local_folder:code_text" and d.confidence == "inferred" for d in deps)
        assert any(d.evidence and d.evidence.get("file") == "code/source/app/Util.java" for d in deps)
    await run(mgr, sf, iid)  # rescan: no duplicates
    with sf() as s:
        assert len(list(s.scalars(select(Dependency).where(Dependency.discovery_method == "inferred")))) == 3
    engine.dispose()


async def test_code_analysis_is_off_by_default(tmp_path):
    root = tmp_path / "P"
    mkpkg(root, "Core", {"util.log:write": []})
    w(root / "App/manifest.v3", manifest())
    w(root / "App/ns/app/trg/node.ndf",
      '<Values version="2.0"><value name="node_type">trigger</value><value name="svc">util.log:write</value></Values>')
    engine, sf, iid, mgr = setup_db(tmp_path, root)
    await run(mgr, sf, iid)
    with sf() as s:
        assert not list(s.scalars(select(Dependency).where(Dependency.discovery_method == "inferred")))
    engine.dispose()


async def test_code_only_scan_adds_inferred_edges_without_rereading_or_removing(tmp_path):
    root = tmp_path / "P"
    mkpkg(root, "Core", {"util.log:write": []})
    w(root / "App/manifest.v3", manifest())
    w(root / "App/ns/app/trg/node.ndf",
      '<Values version="2.0"><value name="node_type">trigger</value><value name="svc">util.log:write</value></Values>')
    engine, sf, iid, mgr = setup_db(tmp_path, root)  # analyze_code NOT set in the instance
    await run(mgr, sf, iid)
    with sf() as s:
        assert not list(s.scalars(select(Dependency).where(Dependency.discovery_method == "inferred")))
        before = s.scalar(select(Asset).where(Asset.qualified_name == "app:trg")).last_scanned_at
    shutil.rmtree(root / "Core")  # a plain scan would now mark Core removed; a code scan must not
    scan = await run(mgr, sf, iid, "code")
    assert scan.status == "succeeded" and scan.kind == "code" and scan.complete is False
    assert scan.assets_removed == 0
    with sf() as s:
        assert s.scalar(select(Asset).where(Asset.qualified_name == "app:trg")).last_scanned_at == before
        assert s.scalar(select(Asset).where(Asset.qualified_name == "util.log:write")).removed_at is None
        deps = list(s.scalars(select(Dependency).where(Dependency.discovery_method == "inferred")))
    assert len(deps) == 1 and deps[0].relationship_type == "references"
    engine.dispose()


async def test_code_scan_holds_no_database_write_lock_while_reading_files(tmp_path, monkeypatch):
    """Progress/heartbeat writes must be possible while the file search runs (it used to block them)."""
    import sqlite3

    from app.scanner import code_analysis

    root = tmp_path / "P"
    mkpkg(root, "Core", {"util.log:write": []})
    w(root / "App/manifest.v3", manifest())
    w(root / "App/ns/app/trg/node.ndf",
      '<Values version="2.0"><value name="node_type">trigger</value><value name="svc">util.log:write</value></Values>')
    engine, sf, iid, mgr = setup_db(tmp_path, root)
    await run(mgr, sf, iid)
    probe: list[str] = []
    real = code_analysis.analyse_package_ex

    def spy(*a, **k):
        try:  # a second connection must be able to write while the analysis reads files
            c = sqlite3.connect(tmp_path / "t.db", timeout=0.2)
            c.execute("UPDATE scan SET target_package = target_package")
            c.commit()
            c.close()
            probe.append("writable")
        except sqlite3.OperationalError:
            probe.append("locked")
        return real(*a, **k)

    monkeypatch.setattr(code_analysis, "analyse_package_ex", spy)
    scan = await run(mgr, sf, iid, "code")
    assert scan.status == "succeeded"
    assert probe and set(probe) == {"writable"}
    engine.dispose()


def test_name_search_is_linear_on_pathological_text():
    """A long unbroken run (e.g. base64) used to take minutes and froze the whole server."""
    import time

    from app.scanner.code_analysis import find_names

    known = {"ns.a:svc", "x:y"}
    blobs = ["A" * 3_000_000, "ab:" * 600_000, '"a",' * 500_000, "a." * 1_500_000 + ":", "\n".join(["w" * 100] * 30000)]
    t = time.time()
    for b in blobs:
        find_names(b, known)
    assert time.time() - t < 15


def test_name_search_still_finds_names_and_lines():
    from app.scanner.code_analysis import find_names

    text = 'x\ncall("ns.a:svc");\nService.doInvoke("x", "y", in);\nhttp://nothing.here "k:v" ns.a:svcNOT\n'
    got = dict(find_names(text, {"ns.a:svc", "x:y"}))
    assert got == {"ns.a:svc": 2, "x:y": 3}
    assert find_names("prefix_ns.a:svc.", {"ns.a:svc"}) == []  # not the same token


def _irt(text: str, *, gz: bool = False, utf16: bool = False, prefix: bytes = b"") -> str:
    import base64
    import gzip

    raw = prefix + (text.encode("utf-16-be") if utf16 else text.encode())
    return base64.b64encode(gzip.compress(raw) if gz else raw).decode()


def test_irtnode_decoding_variants():
    from app.scanner.code_analysis import decode_irtnode, find_name_positions

    cfg = "serviceTemplateName:\n  x.StoredProcedureWithSignature\nconnectionName:\n  acm.config.jdbc:Orbit2SQL\n"
    for kw in ({}, {"gz": True}, {"utf16": True}, {"prefix": b"\x00\x00\x01\x2a"}):
        dec = decode_irtnode(_irt(cfg, **kw))
        assert dec is not None
        assert {n for n, _ in find_name_positions(dec, {"acm.config.jdbc:Orbit2SQL"})} == {"acm.config.jdbc:Orbit2SQL"}, kw
    assert decode_irtnode("***not base64***") is None


def test_irtnode_connection_reference_in_code_scan(tmp_path):
    from app.scanner.code_analysis import CodeAsset, analyse_package

    pkg = tmp_path / "AcmAdapterOrbit"
    svc = pkg / "ns" / "acm" / "orbit" / "pTrack"
    svc.mkdir(parents=True)
    payload = _irt("connectionName:\n  acm.config.jdbc:Orbit2SQL\ninputRecordName:\n  pTrackResponseInput\n")
    (svc / "node.ndf").write_text(
        f'<Values version="2.0"><value name="svc_type">adapterservice</value>'
        f'<value name="IRTNODE_PROPERTY">{payload}</value></Values>'
    )
    known = {"acm.config.jdbc:Orbit2SQL", "acm.orbit:pTrack"}
    a = CodeAsset("acm.orbit:pTrack", "adapter_service", "acm.orbit", "pTrack", False)
    refs, _ = analyse_package(pkg, [a], known)
    assert [(r.target_qualified_name, r.relationship_type, r.via) for r in refs] == [
        ("acm.config.jdbc:Orbit2SQL", "uses_connection", "IRTNODE_PROPERTY")
    ]



def _java_ser(strings: list[str], utf16: set[int] = frozenset()) -> bytes:
    """Binary blob like the real field: markers, length-prefixed strings, some of them UTF-16BE."""
    out = b"\x0b\x04\x00\x00\x00\x01\x05\x01\x04\x19"
    for i, t in enumerate(strings):
        data = t.encode("utf-16-be") if i in utf16 else t.encode()
        out += len(data).to_bytes(2, "big") + data + b"\x01\x04"
    return out


def test_irtnode_real_shape_binary_strings_and_entities():
    import base64

    from app.scanner.code_analysis import decode_irtnode, find_name_positions, irtnode_payloads

    name = "acm.config.jdbc:Orbit2SQL"
    strings = ["com.wm.data.ISMemDataImpl", "serviceTemplateName", "connectionName", name, "templateProperties"]
    for utf16 in (set(), {3}, {0, 1, 2, 3, 4}):
        b64 = base64.b64encode(_java_ser(strings, utf16)).decode()
        dec = decode_irtnode(b64)
        assert {n for n, _ in find_name_positions(dec, {name})} == {name}, utf16
    # length prefix that is itself printable ('(' = 40 chars) must not hide the name
    long_name = "acm.config.jdbc:" + "A" * 24
    dec = decode_irtnode(base64.b64encode(_java_ser([long_name])).decode())
    assert {n for n, _ in find_name_positions(dec, {long_name})} == {long_name}
    # wrapped in XML with line breaks written as character references
    b64 = base64.b64encode(_java_ser(strings)).decode()
    wrapped = "&#xD;\n".join(b64[i : i + 76] for i in range(0, len(b64), 76))
    xml = f'<Values><value name="IRTNODE_PROPERTY">{wrapped}</value></Values>'
    assert [p for p, _ in irtnode_payloads(xml)] == [b64]
    # differs only in letter case: found under the real asset name
    dec = decode_irtnode(base64.b64encode(_java_ser(["acm.config.jdbc:Orbit2Sql"])).decode())
    assert find_name_positions(dec, {name}) == []
    assert {n for n, _ in find_name_positions(dec, {name}, {name.lower(): name})} == {name}


def _tc_strings(strings: list[str]) -> bytes:
    """Java ObjectOutputStream style: 0x74 marker + 2-byte length + text, so the NEXT marker 't' follows a name."""
    out = b"\xac\xed\x00\x05\x0b\x04\x00\x00"
    for t in strings:
        out += b"t" + len(t.encode()).to_bytes(2, "big") + t.encode()
    return out + b"x"


def test_irtnode_marker_byte_after_name_does_not_hide_it():
    import base64

    from app.scanner.code_analysis import decode_irtnode, names_in_decoded

    name = "acm.config.jdbc:Orbit2SQL"
    strings = ["serviceTemplateName", "com.wm.adapter.wmjdbc.services.StoredProcedureWithSignature",
               "connectionName", name, "templateProperties", "pTrackResponse;1"]
    dec = decode_irtnode(base64.b64encode(_tc_strings(strings)).decode())
    assert {n for n, _ in names_in_decoded(dec, {name})} == {name}
    # never reports a shorter known name for a longer, also known, one
    dec = decode_irtnode(base64.b64encode(_tc_strings(["x:getOrders"])).decode())
    assert {n for n, _ in names_in_decoded(dec, {"x:getOrder", "x:getOrders"})} == {"x:getOrders"}


def test_adapter_service_with_extraction_error_is_still_searched(tmp_path):
    import base64

    from app.scanner.code_analysis import CodeAsset, analyse_package

    pkg = tmp_path / "P"
    svc = pkg / "ns" / "a" / "svc"
    svc.mkdir(parents=True)
    payload = base64.b64encode(_tc_strings(["connectionName", "acm.config.jdbc:Orbit2SQL"])).decode()
    (svc / "node.ndf").write_text(f'<Values><value name="IRTNODE_PROPERTY">{payload}</value></Values>')
    a = CodeAsset("a:svc", "adapterservice", "a", "svc", False)
    refs, _ = analyse_package(pkg, [a], {"acm.config.jdbc:Orbit2SQL", "a:svc"})
    assert [(r.target_qualified_name, r.relationship_type) for r in refs] == [("acm.config.jdbc:Orbit2SQL", "uses_connection")]


def test_code_scan_single_package_and_incremental(tmp_path):
    import asyncio

    from sqlalchemy import select
    from test_folder_source import flow_node, flow_xml, manifest, w

    from app.database.models import Dependency, Scan

    root = tmp_path / "P"
    for p in ("A", "B"):
        w(root / p / "manifest.v3", manifest())
        w(root / p / "ns" / p.lower() / "Svc" / "run" / "node.ndf", flow_node())
        w(root / p / "ns" / p.lower() / "Svc" / "run" / "flow.xml", flow_xml())
    for p, other in (("A", "b.Svc:run"), ("B", "a.Svc:run")):
        j = root / p / "code" / "source" / p.lower() / "Svc.java"
        w(j, f'class Svc {{ void f() {{ call("{other}"); }} }}')

    async def go():
        engine, sf, iid, mgr = setup_db(tmp_path, root, analyze_code=False)

        async def run(kind, pkg=None):
            sid = await mgr.start(iid, kind, pkg)
            await mgr.wait(sid)
            with sf() as s:
                sc = s.get(Scan, sid)
                return sc.status, sc.target_package, sc.progress.get("packages_total")

        def code_edges():
            with sf() as s:
                return sorted((d.source_package, d.target_package) for d in s.scalars(
                    select(Dependency).where(Dependency.evidence_source == "local_folder:code_text")))

        await run("full")
        assert code_edges() == []
        st, target, total = await run("code", "A")  # one package only
        assert (st, target, total) == ("succeeded", "A", 1)
        assert code_edges() == [("A", "B")]
        await run("code_incremental")  # B was never searched; A is unchanged
        assert code_edges() == [("A", "B"), ("B", "A")]
        # unchanged since: an incremental code scan searches nothing new, and keeps every edge
        await run("code_incremental")
        assert code_edges() == [("A", "B"), ("B", "A")]
        # a changed Java file is picked up again
        w(root / "A" / "code" / "source" / "a" / "Svc.java", "class Svc {}")
        await run("code_incremental")
        assert code_edges() == [("B", "A")]
        engine.dispose()

    asyncio.run(go())


def test_code_scan_clears_the_not_analysed_note(tmp_path):
    import asyncio

    from sqlalchemy import select
    from test_folder_source import manifest, w

    from app.database.models import Asset

    root = tmp_path / "P"
    w(root / "A" / "manifest.v3", manifest())
    w(root / "A" / "ns" / "a" / "jsvc" / "node.ndf",
      '<Values version="2.0"><value name="svc_type">java</value></Values>')
    (root / "A" / "code" / "source").mkdir(parents=True)
    (root / "A" / "code" / "source" / "a.java").write_text("public final class a { public static void jsvc() {} }")

    async def go():
        engine, sf, iid, mgr = setup_db(tmp_path, root, analyze_code=False)

        def note():
            with sf() as s:
                return s.scalar(select(Asset.references_error).where(Asset.qualified_name == "a:jsvc"))

        sid = await mgr.start(iid, "full")
        await mgr.wait(sid)
        assert "not analysed" in note()  # no code search yet: an honest gap
        sid = await mgr.start(iid, "code", "A")
        await mgr.wait(sid)
        assert note() is None  # searched: no longer listed as a problem
        engine.dispose()

    asyncio.run(go())


def test_plain_scan_after_code_scan_keeps_assets_out_of_the_problem_list(tmp_path):
    import asyncio

    from sqlalchemy import select
    from test_folder_source import manifest, w

    from app.database.models import Asset, Package

    root = tmp_path / "P"
    w(root / "A" / "manifest.v3", manifest())
    w(root / "A" / "ns" / "a" / "jsvc" / "node.ndf",
      '<Values version="2.0"><value name="svc_type">java</value></Values>')
    (root / "A" / "code" / "source").mkdir(parents=True)
    (root / "A" / "code" / "source" / "a.java").write_text("public final class a { public static void jsvc() {} }")

    async def go():
        engine, sf, iid, mgr = setup_db(tmp_path, root, analyze_code=False)

        def state():
            with sf() as s:
                note = s.scalar(select(Asset.references_error).where(Asset.qualified_name == "a:jsvc"))
                raw = s.scalar(select(Package.raw).where(Package.name == "A"))
                return note, (raw or {}).get("code_scan")

        for kind in ("full", "code", "full", "incremental"):
            sid = await mgr.start(iid, kind)
            await mgr.wait(sid)
            note, fp = state()
            if kind == "full" and fp is None:
                assert note is not None  # never code-searched: the gap is real
            else:
                assert note is None, kind  # searched once: later plain scans must not flag it again
                assert fp is not None, kind  # and the incremental fingerprint survives them
        engine.dispose()

    asyncio.run(go())


JAVA_SRC = """package a.b;
public final class Util {
  static final String C = "}{ not a brace";  // } comment {
  public static final void svcOne(IData pipeline) throws ServiceException {
     Service.doInvoke("t.one", "x");
     char c = '{';
  }
  public static final void svcTwo(IData pipeline) {
     Service.doInvoke(NSName.create("t.two:y"), pipeline);
  }
  private static void helper() { Service.doInvoke("t.shared", "z"); }
}
"""


def _java_tree(root):
    from test_folder_source import manifest, w

    w(root / "T" / "manifest.v3", manifest())
    for qn in ("t.one:x", "t.two:y", "t.shared:z"):
        ns, name = qn.split(":")
        w(root / "T" / "ns" / ns.replace(".", "/") / name / "node.ndf",
          '<Values version="2.0"><value name="svc_type">java</value></Values>')
    w(root / "J" / "manifest.v3", manifest())
    for name in ("svcOne", "svcTwo", "svcMissing"):
        w(root / "J" / "ns" / "a" / "b" / "Util" / name / "node.ndf",
          '<Values version="2.0"><value name="svc_type">java</value></Values>')
    (root / "J" / "code" / "source" / "a" / "b").mkdir(parents=True)
    (root / "J" / "code" / "source" / "a" / "b" / "Util.java").write_text(JAVA_SRC)
    (root / "J" / "code" / "source" / "unrelated").mkdir()
    (root / "J" / "code" / "source" / "unrelated" / "Other.java").write_text("class Other {}")


def test_java_dependencies_are_attributed_per_service_method():
    import tempfile
    from pathlib import Path

    from app.scanner.code_analysis import CodeAsset, analyse_package_ex

    with tempfile.TemporaryDirectory() as d:
        root = Path(d)
        _java_tree(root)
        known = {"t.one:x", "t.two:y", "t.shared:z"}
        assets = [CodeAsset(f"a.b.Util:{n}", "java", "a.b.Util", n, False) for n in ("svcOne", "svcTwo", "svcMissing")]
        r = analyse_package_ex(root / "J", assets, known)
    edges = {(x.owner_qualified_name, x.target_qualified_name) for x in r.refs}
    assert ("a.b.Util:svcOne", "t.one:x") in edges and ("a.b.Util:svcTwo", "t.one:x") not in edges
    assert ("a.b.Util:svcTwo", "t.two:y") in edges and ("a.b.Util:svcOne", "t.two:y") not in edges
    # a helper's call could belong to any service of the class: attributed to all of them
    assert {o for o, t in edges if t == "t.shared:z"} == {"a.b.Util:svcOne", "a.b.Util:svcTwo", "a.b.Util:svcMissing"}
    assert all(x.relationship_type == "invokes" for x in r.refs)
    # the class file was read, so all three services count as searched; the unrelated file was not read at all
    assert r.searched == {"a.b.Util:svcOne", "a.b.Util:svcTwo", "a.b.Util:svcMissing"} and not r.missing_source
    assert any("1 Java file(s) do not belong" in x for x in r.warnings)


def test_java_service_without_source_keeps_a_specific_note_and_scanned_ones_lose_it(tmp_path):
    import asyncio

    from sqlalchemy import select

    from app.database.models import Asset

    root = tmp_path / "P"
    _java_tree(root)  # package J has the class file; package T's Java services have no source at all

    async def go():
        engine, sf, iid, mgr = setup_db(tmp_path, root, analyze_code=False)

        def notes():
            with sf() as s:
                return {a.qualified_name: a.references_error for a in s.scalars(select(Asset))}

        sid = await mgr.start(iid, "full")
        await mgr.wait(sid)
        got = notes()
        assert "not analysed" in got["a.b.Util:svcOne"] and "not analysed" in got["t.one:x"]  # nothing searched yet

        for kind in ("code", "full", "incremental"):  # a later plain scan must keep both outcomes
            sid = await mgr.start(iid, kind)
            await mgr.wait(sid)
            got = notes()
            for qn in ("a.b.Util:svcOne", "a.b.Util:svcTwo", "a.b.Util:svcMissing"):
                assert got[qn] is None, (kind, qn)  # the source was read: no warning any more
            for qn in ("t.one:x", "t.two:y", "t.shared:z"):
                assert got[qn] is not None and "Java source file not found" in got[qn], (kind, qn)
        engine.dispose()

    asyncio.run(go())


def test_parallel_code_scan_matches_sequential(tmp_path):
    import asyncio

    from sqlalchemy import select

    from app.database.models import Dependency

    root = tmp_path / "P"
    _java_tree(root)
    for p in range(10):  # more packages so several workers are really in flight
        for q in (1, 2):
            from test_folder_source import manifest, w

            w(root / f"X{p}" / "manifest.v3", manifest())
            w(root / f"X{p}" / "ns" / "x" / "Cls" / f"m{q}" / "node.ndf",
              '<Values version="2.0"><value name="svc_type">java</value></Values>')
        (root / f"X{p}" / "code" / "source" / "x").mkdir(parents=True)
        (root / f"X{p}" / "code" / "source" / "x" / "Cls.java").write_text(
            'class Cls { void m1() { c("t.one", "x"); } void m2() { c("t.two", "y"); } }')

    async def edges(workers):
        engine, sf, iid, mgr = setup_db(tmp_path / f"w{workers}", root, concurrency=workers)
        sid = await mgr.start(iid, "full")
        await mgr.wait(sid)
        sid = await mgr.start(iid, "code")
        await mgr.wait(sid)
        with sf() as s:
            out = sorted((d.source_package, d.relationship_type, d.evidence["file"], d.evidence["line"])
                         for d in s.scalars(select(Dependency).where(Dependency.discovery_method == "inferred")))
        engine.dispose()
        return out

    (tmp_path / "w1").mkdir()
    (tmp_path / "w8").mkdir()
    one, many = asyncio.run(edges(1)), asyncio.run(edges(8))
    assert one and one == many


def test_unowned_java_files_are_never_opened(tmp_path, monkeypatch):
    import app.scanner.code_analysis as ca
    from app.scanner.code_analysis import CodeAsset, analyse_package_ex

    root = tmp_path / "J"
    (root / "code" / "source" / "a").mkdir(parents=True)
    (root / "code" / "source" / "a" / "Mine.java").write_text("class Mine {}")
    for i in range(50):
        (root / "code" / "source" / "a" / f"Other{i}.java").write_text("class O {}")
    opened: list[str] = []
    real = ca._read
    monkeypatch.setattr(ca, "_read", lambda p: (opened.append(p.name), real(p))[1])
    r = analyse_package_ex(root, [CodeAsset("a.Mine:svc", "java", "a.Mine", "svc", False)], {"a.Mine:svc"})
    assert opened == ["Mine.java"] and r.searched == {"a.Mine:svc"}


def test_java_tokeniser_is_linear_on_pathological_files():
    import time

    from app.scanner.code_analysis import find_name_positions, java_members

    blobs = [
        "/*" * 1_000_000,  # many unterminated comment openers
        '"' * 2_000_000,  # unterminated strings
        "'" * 2_000_000,
        "{" * 2_000_000,
        "class A {" + "void m(){ }" * 300_000 + "}",
        "}" * 2_000_000,
        "a(" * 1_000_000,
    ]
    t = time.time()
    for b in blobs:
        java_members(b)
        find_name_positions(b, {"a:b"})
    assert time.time() - t < 20


def test_factory_expands_home_in_a_stored_folder_path(tmp_path, monkeypatch):
    for var in ("HOME", "USERPROFILE"):
        monkeypatch.setenv(var, str(tmp_path))
    mkpkg(tmp_path / "P", "pkg", {"p.q:svc": []})
    build = default_source_factory(_App())
    source = build(IntegrationServerInstance(scan_config={"source": "folder", "folder_path": "~/P"}))
    assert source.root == tmp_path / "P"
    for var in ("HOME", "USERPROFILE"):
        monkeypatch.setenv(var, "//attacker/share")
    with pytest.raises(SourceError, match="UNC"):
        build(IntegrationServerInstance(scan_config={"source": "folder", "folder_path": "~/P"}))
