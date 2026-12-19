"""Parallel package scanning: equivalence with a sequential scan, cancellation, races, SQLite safety."""
from __future__ import annotations

import asyncio
import os
import sys
import threading

import pytest
from sqlalchemy import select, text
from test_folder_source import flow_node, flow_xml, manifest, w

from app.api.schemas import InstanceIn
from app.database.database import create_db_engine, make_session_factory, run_migrations
from app.database.models import Asset, Dependency, IntegrationServerInstance, Package, Scan, ScanError
from app.scanner.folder_source import FolderInventorySource, ScanStopped, _walk_assets
from app.services.scan_config import DEFAULT_CONCURRENCY, parse_concurrency
from app.services.scan_service import ScanManager, default_source_factory


class _App:
    class state:  # noqa: N801
        credential_store = None


def build_tree(root, n_pkgs=8, n_assets=6, *, failing=False):
    """n_pkgs packages; every package calls the next one (cross-package references); the same qualified
    name ``shared.util:log`` exists in two packages; one package has no ``ns`` folder (a warning); one has a
    malformed node file (extraction error); optionally one whose ``ns`` is a symlink (the package fails)."""
    for p in range(n_pkgs):
        pk = root / f"Pkg{p:02d}"
        w(pk / "manifest.v3", manifest(version=f"1.{p}"))
        for a in range(n_assets):
            d = pk / "ns" / f"app{p:02d}" / "svc" / f"s{a}"
            w(d / "node.ndf", flow_node(rec_ref=f"app{p:02d}.docs:Doc" if a == 0 else None))
            w(d / "flow.xml", flow_xml(f"app{(p + 1) % n_pkgs:02d}.svc:s{a}", "shared.util:log", "pub.x:y"))
        w(pk / "ns/app/docs/Doc/node.ndf", '<Values version="2.0"><value name="node_type">record</value></Values>')
    for p in (0, 1):  # duplicate qualified name in two packages
        d = root / f"Pkg{p:02d}/ns/shared/util/log"
        w(d / "node.ndf", flow_node())
        w(d / "flow.xml", flow_xml())
    w(root / "Pkg02/ns/bad/oops/node.ndf", "<Values><value name='x'>")
    w(root / "NoNs/manifest.v3", manifest())
    if failing:
        w(root / "Linked/manifest.v3", manifest())
        (root / "elsewhere/ns").mkdir(parents=True)
        os.symlink(root / "elsewhere/ns", root / "Linked/ns")


def make_env(tmp_path, root, name="db", **cfg):
    engine = create_db_engine(tmp_path / f"{name}.db")
    run_migrations(engine)
    sf = make_session_factory(engine)
    with sf() as s, s.begin():
        i = IntegrationServerInstance(name="F", host="local", port=1, username="-",
                                      scan_config={"source": "folder", "folder_path": str(root), **cfg})
        s.add(i)
        s.flush()
        iid = i.id
    return engine, sf, iid, ScanManager(sf, default_source_factory(_App()), backoff_s=0)


async def run_scan(mgr, sf, iid, kind="full"):
    sid = await mgr.start(iid, kind, None)
    await mgr.wait(sid)
    with sf() as s:
        return s.get(Scan, sid)


def snapshot(sf, iid, scan):
    """Everything a scan stores, minus ids/timestamps; used to compare two scans."""
    with sf() as s:
        ids = {a.id: a for a in s.scalars(select(Asset).where(Asset.instance_id == iid))}
        assets = sorted(
            (a.package_name, a.qualified_name, a.asset_type, a.checksum, a.extraction_status,
             a.extraction_error, a.references_error, a.removed_at is None, a.raw.get("files") if a.raw else None)
            for a in ids.values()
        )
        deps = sorted(
            (ids[d.source_asset_id].package_name, ids[d.source_asset_id].qualified_name, d.relationship_type,
             d.resolution_status, d.target_ref or "",
             ids[d.target_asset_id].package_name if d.target_asset_id else None,
             ids[d.target_asset_id].qualified_name if d.target_asset_id else None, d.discovery_method)
            for d in s.scalars(select(Dependency).where(Dependency.instance_id == iid))
        )
        errors = sorted(
            (e.package_name or "", e.asset_name or "", e.phase or "", e.category, e.message)
            for e in s.scalars(select(ScanError).where(ScanError.scan_id == scan.id))
        )
        pkgs = sorted((p.name, p.version, p.enabled, p.removed_at is None) for p in s.scalars(select(Package)))
    counters = {k: getattr(scan, k) for k in (
        "packages_scanned", "assets_discovered", "assets_updated", "assets_unchanged", "assets_removed",
        "dependencies_discovered", "unresolved_references", "extraction_errors", "api_errors")}
    return {"assets": assets, "deps": deps, "errors": errors, "pkgs": pkgs, "counters": counters,
            "status": scan.status, "complete": scan.complete}


# ---------------------------------------------------------------- configuration


def test_parse_concurrency_is_total_and_clamped():
    assert DEFAULT_CONCURRENCY == 4
    for bad in (None, True, False, "abc", "", [], {}, 2.5, float("nan"), float("inf"), object()):
        assert parse_concurrency(bad) == 4, bad
    assert parse_concurrency(1) == 1 and parse_concurrency(16) == 16
    assert parse_concurrency(0) == 1 and parse_concurrency(-3) == 1 and parse_concurrency(99) == 16
    assert parse_concurrency("8") == 8 and parse_concurrency(8.0) == 8


def test_api_validates_concurrency_but_old_values_keep_working(client, tmp_path):
    folder = tmp_path / "P"
    folder.mkdir()

    def post(name, **cfg):
        return client.post("/api/instances", json={"name": name, "scan_config": {"folder_path": str(folder), **cfg}})

    for i, bad in enumerate((0, 17, -1, "4", 2.5, True, [], {})):
        assert post(f"bad{i}", concurrency=bad).status_code == 422, bad
    ok = post("ok", concurrency=16)
    assert ok.status_code == 201 and ok.json()["scan_config"]["concurrency"] == 16
    nul = post("nul", concurrency=None)
    assert nul.status_code == 201 and "concurrency" not in nul.json()["scan_config"]  # -> default 4
    assert post("none").json()["scan_config"].get("concurrency") is None
    with pytest.raises(ValueError):
        InstanceIn(name="x", scan_config={"folder_path": "/x", "concurrency": 0})


async def test_stored_garbage_concurrency_does_not_break_a_scan(tmp_path):
    root = tmp_path / "P"
    build_tree(root, 3, 2)
    for i, junk in enumerate(("abc", True, 0, 500, None, [1])):
        engine, sf, iid, mgr = make_env(tmp_path, root, f"g{i}", concurrency=junk)
        sc = await run_scan(mgr, sf, iid)
        assert sc.status in ("succeeded", "partial"), (junk, sc.status)
        assert sc.progress["concurrency"] == parse_concurrency(junk)
        engine.dispose()


# ---------------------------------------------------------------- equivalence


async def test_parallel_scan_equals_sequential_scan(tmp_path):
    root = tmp_path / "P"
    build_tree(root, failing=sys.platform != "win32")
    snaps = {}
    for n in (1, 4, 16):
        engine, sf, iid, mgr = make_env(tmp_path, root, f"c{n}", concurrency=n)
        sc = await run_scan(mgr, sf, iid)
        assert sc.progress["concurrency"] == n
        snaps[n] = snapshot(sf, iid, sc)
        # incremental re-scan afterwards must also agree (checksum comparison works with parallel results)
        sc2 = await run_scan(mgr, sf, iid, "incremental")
        snaps[(n, "inc")] = snapshot(sf, iid, sc2)
        engine.dispose()
    assert snaps[1]["assets"] and snaps[1]["deps"]
    assert snaps[4] == snaps[1] and snaps[16] == snaps[1]
    assert snaps[(4, "inc")] == snaps[(1, "inc")] and snaps[(16, "inc")] == snaps[(1, "inc")]
    if sys.platform != "win32":  # the symlinked-ns package failed; the others were stored regardless
        assert snaps[1]["status"] == "partial" and snaps[1]["complete"] is False
        assert any(e[0] == "Linked" and e[2] == "package" for e in snaps[1]["errors"])
        assert snaps[1]["counters"]["packages_scanned"] == 9
    # warnings are attributed to the package they belong to, whatever ran in parallel
    assert any(e[0] == "NoNs" and "no 'ns' directory" in e[4] for e in snaps[16]["errors"])
    assert any(e[0] == "Pkg02" and e[1] == "bad:oops" for e in snaps[16]["errors"])


async def test_package_failure_does_not_stop_the_others_in_parallel(tmp_path):
    if sys.platform == "win32":
        pytest.skip("symlink needs privileges")
    root = tmp_path / "P"
    build_tree(root, 5, 3, failing=True)
    engine, sf, iid, mgr = make_env(tmp_path, root, concurrency=8)
    sc = await run_scan(mgr, sf, iid)
    assert sc.status == "partial" and sc.api_errors == 1 and sc.packages_scanned == 6
    with sf() as s:
        names = set(s.scalars(select(Asset.package_name).where(Asset.instance_id == iid)))
        msgs = [e.message for e in s.scalars(select(ScanError).where(ScanError.package_name == "Linked"))]
    assert "Linked" not in names and len(names) >= 5
    assert len(msgs) == 1 and "symbolic link" in msgs[0]
    engine.dispose()


async def test_repeated_parallel_scans_are_stable_and_never_locked(tmp_path):
    root = tmp_path / "P"
    build_tree(root, 6, 5)
    engine, sf, iid, mgr = make_env(tmp_path, root, "base", concurrency=1)
    base = snapshot(sf, iid, await run_scan(mgr, sf, iid))
    engine.dispose()
    for i in range(20):
        engine, sf, iid, mgr = make_env(tmp_path, root, f"it{i}", concurrency=8)
        sc = await run_scan(mgr, sf, iid)
        snap = snapshot(sf, iid, sc)
        assert snap == base, f"iteration {i} differs"
        assert not any("locked" in e[4].lower() for e in snap["errors"])
        # and a second, full scan on the same database (updates, not inserts) stays identical too
        sc2 = await run_scan(mgr, sf, iid)
        assert snapshot(sf, iid, sc2)["assets"] == base["assets"]
        assert sc2.assets_discovered == 0 and sc2.status == sc.status
        engine.dispose()


async def test_two_instances_scanning_at_once_never_hit_database_is_locked(tmp_path):
    root = tmp_path / "P"
    build_tree(root, 10, 8)
    engine = create_db_engine(tmp_path / "two.db")
    run_migrations(engine)
    sf = make_session_factory(engine)
    ids = []
    with sf() as s, s.begin():
        for n in ("A", "B", "C"):
            i = IntegrationServerInstance(name=n, host="h", port=1, username="-",
                                          scan_config={"source": "folder", "folder_path": str(root),
                                                       "concurrency": 8})
            s.add(i)
            s.flush()
            ids.append(i.id)
    mgr = ScanManager(sf, default_source_factory(_App()), backoff_s=0)
    sids = [await mgr.start(i, "full") for i in ids]
    # an unrelated writer keeps committing meanwhile (the API does this on settings/instance edits)
    stop = threading.Event()
    writes = []

    def writer():
        while not stop.is_set():
            with sf() as s, s.begin():
                s.execute(text("UPDATE integration_server_instance SET name = name"))
            writes.append(1)

    th = threading.Thread(target=writer)
    th.start()
    try:
        await asyncio.gather(*(mgr.wait(s) for s in sids))
    finally:
        stop.set()
        th.join()
    with sf() as s:
        scans = [s.get(Scan, x) for x in sids]
        msgs = [e.message for e in s.scalars(select(ScanError))]
    assert all(sc.status == "partial" or sc.status == "succeeded" for sc in scans), [sc.status for sc in scans]
    assert not any("locked" in m.lower() for m in msgs), msgs[:3]
    assert writes
    engine.dispose()


def test_busy_timeout_applies_to_every_pooled_connection(tmp_path):
    engine = create_db_engine(tmp_path / "p.db")
    conns = [engine.connect() for _ in range(14)]  # beyond the default pool of 5 + 10
    try:
        for c in conns:
            assert c.exec_driver_sql("PRAGMA busy_timeout").scalar() == 30000
            assert c.exec_driver_sql("PRAGMA foreign_keys").scalar() == 1
    finally:
        for c in conns:
            c.close()
        engine.dispose()
    assert engine.pool.size() >= 0


# ---------------------------------------------------------------- cancellation


class _SlowFolder(FolderInventorySource):
    """Folder source whose package reads take a while and can be observed."""

    started: list[str]
    gate: asyncio.Event

    async def list_package_assets(self, package, known_unchanged=frozenset()):
        self.started.append(package)
        await asyncio.sleep(0.15)
        return await super().list_package_assets(package, known_unchanged)


async def test_cancel_stops_all_in_flight_packages_and_keeps_saved_ones(tmp_path):
    root = tmp_path / "P"
    build_tree(root, 12, 3)
    engine, sf, iid, mgr = make_env(tmp_path, root, concurrency=1)
    first = await run_scan(mgr, sf, iid)  # a complete scan: everything exists
    assert first.status in ("succeeded", "partial")
    with sf() as s:
        before = s.scalar(select(text("count(*)")).select_from(Asset).where(Asset.removed_at.is_(None)))

    started: list[str] = []

    def factory(inst):
        src = _SlowFolder(root)
        src.started = started
        return src

    mgr2 = ScanManager(sf, factory, backoff_s=0)
    with sf() as s, s.begin():
        s.get(IntegrationServerInstance, iid).scan_config = {
            "source": "folder", "folder_path": str(root), "concurrency": 4}
    sid = await mgr2.start(iid, "full")
    for _ in range(100):
        await asyncio.sleep(0.02)
        if len(started) >= 4:
            break
    assert len(started) >= 4
    mgr2.request_cancel(sid)
    await asyncio.wait_for(mgr2.wait(sid), 5)
    with sf() as s:
        sc = s.get(Scan, sid)
        live = s.scalar(select(text("count(*)")).select_from(Asset).where(Asset.removed_at.is_(None)))
        errs = [e for e in s.scalars(select(ScanError).where(ScanError.scan_id == sid))]
    assert sc.status == "cancelled" and sc.complete is False
    assert sc.assets_removed == 0 and live == before  # nothing marked removed
    assert not any(e.phase == "package" for e in errs)  # cancel is not a package failure
    assert len(started) < 12  # queued packages never started
    assert sc.progress["in_progress"] == []
    leftover = [t for t in asyncio.all_tasks() if (t.get_name() or "").startswith(f"scan-{sid}")]
    assert not leftover
    engine.dispose()


def test_reader_thread_stops_on_cancel_flag(tmp_path):
    root = tmp_path / "ns"
    for i in range(5):
        w(root / f"a{i}/node.ndf", flow_node())
    stop = threading.Event()
    assert len(list(_walk_assets(str(root), lambda e: None, stop))) == 5
    stop.set()
    with pytest.raises(ScanStopped):
        list(_walk_assets(str(root), lambda e: None, stop))


# ---------------------------------------------------------------- timing + stats


async def test_timing_summary_is_recorded_and_counts_files(tmp_path, caplog):
    root = tmp_path / "P"
    build_tree(root, 4, 3)
    engine, sf, iid, mgr = make_env(tmp_path, root, concurrency=4)
    with caplog.at_level("INFO", logger="wm_explorer.scan"):
        sc = await run_scan(mgr, sf, iid)
    t = sc.progress["timing"]
    for k in ("listing_s", "read_parse_s", "read_parse_wall_s", "persist_s", "dependencies_s", "removal_s",
              "files_opened", "bytes_read"):
        assert k in t, k
    # per package: 3 flows (node+flow) + Doc (node) + shared.util:log in Pkg00/01 (node+flow) [+ bad node in Pkg02]
    assert t["files_opened"] > 0 and t["bytes_read"] > 0
    assert any("timing:" in r.getMessage() and "files opened" in r.getMessage() for r in caplog.records)
    assert not any(str(root) in r.getMessage() for r in caplog.records)  # no paths in the log
    engine.dispose()


@pytest.mark.skipif(sys.platform == "win32" or os.geteuid() == 0, reason="needs POSIX permissions")
async def test_unreadable_file_is_recorded_and_scan_continues(tmp_path):
    root = tmp_path / "P"
    build_tree(root, 3, 2)
    locked = root / "Pkg01/ns/app01/svc/s0/flow.xml"
    locked.chmod(0)
    try:
        engine, sf, iid, mgr = make_env(tmp_path, root, concurrency=4)
        sc = await run_scan(mgr, sf, iid)
    finally:
        locked.chmod(0o644)
    with sf() as s:
        a = s.scalar(select(Asset).where(Asset.qualified_name == "app01.svc:s0"))
    assert a.extraction_status == "partial" and "cannot read (PermissionError)" in a.extraction_error
    assert sc.status in ("succeeded", "partial")
    engine.dispose()


async def test_warnings_are_drained_per_package_not_globally(tmp_path):
    from app.scanner.package_scanner import fetch_package

    root = tmp_path / "P"
    build_tree(root, 2, 2)
    w(root / "NoNs/manifest.v3", manifest())

    async def guard(call, label):
        return await call()

    async with FolderInventorySource(root) as src:
        await src.list_packages()
        await src.list_package_assets("NoNs")  # package B's warning is now pending ...
        other = await fetch_package(src, "Pkg00", {}, force=True, guard=guard)  # ... A must not take it
        assert [w_ for c, w_ in other.warnings if c == "extraction"] == []
        mine = await fetch_package(src, "NoNs", {}, force=True, guard=guard)
        assert any("no 'ns' directory" in w_ for _c, w_ in mine.warnings)
        assert src.drain_warnings() == []


# ---- regression tests for the review findings -------------------------------------------------------------


def test_only_one_package_is_persisted_at_a_time(tmp_path, monkeypatch):
    """The single-writer lock: no two _persist_package calls may overlap, whatever the concurrency."""
    import time

    import app.services.scan_service as ss

    root = tmp_path / "P"
    build_tree(root, n_pkgs=12, n_assets=4)
    real = ss._persist_package
    state = {"now": 0, "max": 0}
    guard = threading.Lock()

    def spy(*a, **k):
        with guard:
            state["now"] += 1
            state["max"] = max(state["max"], state["now"])
        try:
            time.sleep(0.01)  # widen the window so an overlap would show
            return real(*a, **k)
        finally:
            with guard:
                state["now"] -= 1

    monkeypatch.setattr(ss, "_persist_package", spy)

    async def go():
        engine, sf, iid, mgr = make_env(tmp_path, root, concurrency=8)
        sid = await mgr.start(iid, "full")
        await mgr.wait(sid)
        engine.dispose()

    asyncio.run(go())
    assert state["max"] == 1


def test_reader_stopped_before_cancel_flag_is_not_a_package_failure(tmp_path, monkeypatch):
    """request_cancel sets the thread stop flag first; a ScanStopped from a reader in that window must not be
    recorded as a failed package even though run.cancel is not set yet."""
    import app.services.scan_service as ss

    root = tmp_path / "P"
    build_tree(root, n_pkgs=3, n_assets=2)

    async def raises_stopped(self, *a, **k):  # noqa: ARG001
        raise ScanStopped("scan cancelled")

    monkeypatch.setattr(ss.FolderInventorySource, "list_package_assets", raises_stopped)

    async def go():
        engine, sf, iid, mgr = make_env(tmp_path, root, concurrency=2)
        sid = await mgr.start(iid, "full")
        await mgr.wait(sid)
        with sf() as s:
            errs = s.scalars(select(ScanError).where(ScanError.scan_id == sid)).all()
            sc = s.get(Scan, sid)
        engine.dispose()
        return errs, sc

    errs, sc = asyncio.run(go())
    assert not [e for e in errs if "ScanStopped" in (e.message or "")]


@pytest.mark.skipif(not hasattr(os, "mkfifo"), reason="needs POSIX FIFOs")
def test_fifo_named_node_file_does_not_hang_a_reader(tmp_path):
    from app.scanner.folder_source import ReadStats, _load_xml

    fifo = tmp_path / "node.ndf"
    os.mkfifo(fifo)
    done = {}

    def go():
        done["r"] = _load_xml(str(fifo), "node.ndf", False, ReadStats())

    t = threading.Thread(target=go, daemon=True)
    t.start()
    t.join(5)
    assert not t.is_alive(), "reader blocked on a FIFO"
    assert done["r"].error and "cannot read" in done["r"].error


def test_read_is_bounded_when_a_file_grows_past_the_cap(tmp_path, monkeypatch):
    import hashlib

    import app.scanner.folder_source as fs

    monkeypatch.setattr(fs, "MAX_FILE_BYTES", 1000)
    p = tmp_path / "node.ndf"
    p.write_bytes(b"<a>" + b"x" * 5000 + b"</a>")
    r = fs._load_xml(str(p), "node.ndf", False, fs.ReadStats())
    assert r.root is None and "larger than" in r.error
    assert r.digest == hashlib.sha256(p.read_bytes()).hexdigest()  # same digest as ever, even oversized
