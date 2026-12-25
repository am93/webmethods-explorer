from __future__ import annotations

import asyncio
import json
import shutil
from pathlib import Path

import pytest
from sqlalchemy import event, func, select

from app.database.database import create_db_engine, make_session_factory, run_migrations
from app.database.models import (
    Asset,
    AssetSnapshot,
    Dependency,
    IntegrationServerInstance,
    Package,
    Scan,
    ScanError,
)
from app.scanner.fixture_source import FixtureInventorySource
from app.services import scan_service
from app.services.scan_service import (
    ScanConflictError,
    ScanManager,
    _recover_interrupted,
)

FIX = Path(__file__).parent / "fixtures"


@pytest.fixture
def sf(tmp_path):
    engine = create_db_engine(tmp_path / "scan.db")
    run_migrations(engine)
    yield make_session_factory(engine)
    engine.dispose()


def mk_instance(sf, name="A", **cfg):
    with sf() as s, s.begin():
        i = IntegrationServerInstance(name=name, host="h", port=1, username="u", scan_config=cfg)
        s.add(i)
        s.flush()
        return i.id


@pytest.fixture
def fixdir(tmp_path):
    d = tmp_path / "fx"
    shutil.copytree(FIX / "sample", d)
    return d


def manager(sf, sources: dict | None = None, **kw):
    """sources: instance name -> directory (default: instance.scan_config['fixture_dir'])."""

    def factory(inst):
        return FixtureInventorySource(inst.scan_config["fixture_dir"], latency_s=inst.scan_config.get("lat", 0))

    return ScanManager(sf, factory, backoff_s=0, **kw)


async def run_scan(mgr, iid, kind="full", package=None):
    sid = await mgr.start(iid, kind, package)
    await mgr.wait(sid)
    return sid


def scan_row(sf, sid) -> Scan:
    with sf() as s:
        return s.get(Scan, sid)


def assets(sf, iid, **flt):
    with sf() as s:
        return {(a.package_name, a.qualified_name): a for a in s.scalars(select(Asset).where(Asset.instance_id == iid))}


# ---------------------------------------------------------------- tests


async def test_initial_full_scan(sf, fixdir):
    iid = mk_instance(sf, source="fixture", fixture_dir=str(fixdir))
    mgr = manager(sf)
    sid = await run_scan(mgr, iid)
    sc = scan_row(sf, sid)
    assert sc.status == "succeeded" and sc.complete is True
    assert sc.packages_scanned == 3
    assert sc.assets_discovered == 13 and sc.assets_updated == 0 and sc.assets_unchanged == 0
    assert sc.extraction_errors == 2  # broken flow + partialRefs
    assert sc.dependencies_discovered == 9
    assert sc.unresolved_references == 1
    assert sc.progress["phase"] == "done" and sc.progress["packages_done"] == 3
    a = assets(sf, iid)
    assert len(a) == 13
    broken = a[("AcmeOrders", "acme.orders.flows:broken")]
    assert broken.extraction_status == "error" and "unexpected end" in broken.extraction_error
    assert a[("AcmeOrders", "acme.orders.flows:partialRefs")].references_error
    assert a[("AcmeOrders", "acme.orders.flows:processOrder")].namespace_path == "acme.orders.flows"
    with sf() as s:
        assert s.scalar(select(func.count()).select_from(Package)) == 3
        # local checksum fallback for AcmeOrders (no checksums.json), server checksum elsewhere
        assert a[("AcmeOrders", "acme.orders.flows:validate")].source["checksum_origin"] == "local"
        assert a[("AcmeCore", "acme.core.docs:Order")].source["checksum_origin"] == "server"
        cats = {e.category for e in s.scalars(select(ScanError).where(ScanError.scan_id == sid))}
        assert cats == {"extraction"}


async def test_dependency_direction(sf, fixdir):
    iid = mk_instance(sf, source="fixture", fixture_dir=str(fixdir))
    await run_scan(manager(sf), iid)
    with sf() as s:
        ids = {a.qualified_name: a.id for a in s.scalars(select(Asset))}
        edges = {(d.source_asset_id, d.target_asset_id, d.target_ref) for d in s.scalars(select(Dependency))}
        po, trig = ids["acme.orders.flows:processOrder"], ids["acme.orders.triggers:orderTrigger"]
        # references: consumer -> dependency
        assert (po, ids["acme.core.docs:Order"], None) in edges
        assert (po, ids["acme.core.util:formatDate"], None) in edges
        # dependents of processOrder naming the trigger are inverted: trigger -> processOrder
        assert (trig, po, None) in edges
        assert (po, trig, None) not in edges
        # REST descriptor consumes processOrder
        assert (ids["acme.orders.rest:ordersApi"], po, None) in edges
        unresolved = [d for d in s.scalars(select(Dependency)) if d.target_asset_id is None]
        assert [(d.target_ref, d.resolution_status, d.confidence) for d in unresolved] == [
            ("acme.legacy.billing:charge", "unresolved", "unresolved")
        ]
        # cross-package edge records both packages
        cross = s.scalar(select(Dependency).where(Dependency.source_asset_id == po,
                                                  Dependency.target_asset_id == ids["acme.core.docs:Order"]))
        assert (cross.source_package, cross.target_package) == ("AcmeOrders", "AcmeCore")


async def test_incremental_skips_unchanged(sf, fixdir):
    iid = mk_instance(sf, source="fixture", fixture_dir=str(fixdir))
    mgr = manager(sf)
    await run_scan(mgr, iid, "full")
    with sf() as s:
        deps_before = s.scalar(select(func.count()).select_from(Dependency))
        assert s.scalar(select(func.count()).select_from(AssetSnapshot)) == 0
    sid = await run_scan(mgr, iid, "incremental")
    sc = scan_row(sf, sid)
    assert sc.status == "succeeded" and sc.complete is False  # only full scans are complete
    assert sc.assets_discovered == 0 and sc.assets_updated == 0 and sc.assets_unchanged == 13
    assert sc.dependencies_discovered == 0
    with sf() as s:
        assert s.scalar(select(func.count()).select_from(Dependency)) == deps_before
        assert s.scalar(select(func.count()).select_from(AssetSnapshot)) == 0


async def test_changed_asset_refreshed_and_removed_only_by_complete_full(sf, fixdir, tmp_path):
    iid = mk_instance(sf, source="fixture", fixture_dir=str(fixdir))
    mgr = manager(sf)
    await run_scan(mgr, iid, "full")
    v2 = tmp_path / "v2"
    shutil.copytree(FIX / "sample_v2", v2)
    with sf() as s, s.begin():
        inst = s.get(IntegrationServerInstance, iid)
        inst.scan_config = {"source": "fixture", "fixture_dir": str(v2)}
    # incremental: change picked up, new asset created, but NOTHING removed
    sid = await run_scan(mgr, iid, "incremental")
    sc = scan_row(sf, sid)
    assert sc.status == "succeeded"
    assert (sc.assets_discovered, sc.assets_updated, sc.assets_removed) == (1, 1, 0)
    a = assets(sf, iid)
    po = a[("AcmeOrders", "acme.orders.flows:processOrder")]
    assert po.checksum == "o-po-2" and po.description.endswith("(v2)")
    assert a[("AcmeAdapters", "acme.adapters.jdbc:legacyInsert")].removed_at is None
    with sf() as s:
        assert s.scalar(select(func.count()).select_from(AssetSnapshot)) == 0  # written but never read: stopped
        helpers = s.scalar(select(Asset.id).where(Asset.qualified_name == "acme.core.util:Helpers"))
        assert s.scalar(select(func.count()).select_from(Dependency).where(
            Dependency.source_asset_id == po.id, Dependency.target_asset_id == helpers)) == 1
        # old edges of the changed asset were replaced, not duplicated
        assert s.scalar(select(func.count()).select_from(Dependency).where(Dependency.source_asset_id == po.id)) == 5
    # full scan of v2: complete -> legacyInsert removed
    sid = await run_scan(mgr, iid, "full")
    sc = scan_row(sf, sid)
    assert sc.complete and sc.assets_removed == 1
    a = assets(sf, iid)
    assert a[("AcmeAdapters", "acme.adapters.jdbc:legacyInsert")].removed_at is not None
    assert a[("AcmeOrders", "acme.orders.flows:cancelOrder")].removed_at is None
    # re-appearing clears removed_at
    with sf() as s, s.begin():
        s.get(IntegrationServerInstance, iid).scan_config = {"source": "fixture", "fixture_dir": str(fixdir)}
    await run_scan(mgr, iid, "full")
    a = assets(sf, iid)
    assert a[("AcmeAdapters", "acme.adapters.jdbc:legacyInsert")].removed_at is None
    assert a[("AcmeOrders", "acme.orders.flows:cancelOrder")].removed_at is not None


async def test_failed_package_makes_partial_and_keeps_inventory(sf, fixdir):
    iid = mk_instance(sf, source="fixture", fixture_dir=str(fixdir))
    mgr = manager(sf)
    await run_scan(mgr, iid, "full")
    before = {k: v.id for k, v in assets(sf, iid).items()}
    (fixdir / "failures.json").write_text('{"packages": {"AcmeOrders": {"error": "boom", "category": "timeout"}}}')
    # also drop an asset from a healthy package: must NOT be removed by a partial scan
    p = fixdir / "packages/AcmeCore/assets.json"
    import json
    data = json.loads(p.read_text())
    data["assets"] = [x for x in data["assets"] if not x["qualified_name"].endswith("Helpers")]
    p.write_text(json.dumps(data))
    sid = await run_scan(mgr, iid, "full")
    sc = scan_row(sf, sid)
    assert sc.status == "partial" and sc.complete is False and sc.assets_removed == 0
    assert sc.api_errors == 1
    after = assets(sf, iid)
    assert {k: v.id for k, v in after.items()} == before
    assert all(a.removed_at is None for a in after.values())
    with sf() as s:
        err = s.scalar(select(ScanError).where(ScanError.scan_id == sid, ScanError.phase == "package"))
        assert err.package_name == "AcmeOrders" and err.category == "timeout" and "boom" in err.message
    # a package scan of a failing package fails (nothing else scanned)
    sid = await run_scan(mgr, iid, "package", "AcmeOrders")
    assert scan_row(sf, sid).status == "failed"


async def test_interrupted_recovery(sf):
    iid = mk_instance(sf)
    with sf() as s, s.begin():
        s.add(Scan(id="r1", instance_id=iid, kind="full", status="running"))
        s.add(Scan(id="q1", instance_id=iid, kind="full", status="queued"))
        s.add(Scan(id="d1", instance_id=iid, kind="full", status="succeeded"))
    assert _recover_interrupted(sf) == 2
    assert {scan_row(sf, i).status for i in ("r1", "q1")} == {"interrupted"}
    assert scan_row(sf, "d1").status == "succeeded"


async def test_multi_instance_isolation(sf, fixdir):
    a = mk_instance(sf, "A", source="fixture", fixture_dir=str(fixdir))
    b = mk_instance(sf, "B", source="fixture", fixture_dir=str(fixdir))
    mgr = manager(sf)
    s1, s2 = await asyncio.gather(mgr.start(a, "full"), mgr.start(b, "full"))  # concurrent, different instances
    await asyncio.gather(mgr.wait(s1), mgr.wait(s2))
    assert scan_row(sf, s1).status == scan_row(sf, s2).status == "succeeded"
    assert len(assets(sf, a)) == len(assets(sf, b)) == 13
    # instance B loses an asset: A is untouched
    import json
    p = fixdir / "packages/AcmeCore/assets.json"
    data = json.loads(p.read_text())
    data["assets"] = data["assets"][:-1]
    p.write_text(json.dumps(data))
    with sf() as s, s.begin():
        s.get(IntegrationServerInstance, b).scan_config = {"source": "fixture", "fixture_dir": str(fixdir)}
    await run_scan(mgr, b, "full")
    assert sum(1 for x in assets(sf, a).values() if x.removed_at) == 0
    assert sum(1 for x in assets(sf, b).values() if x.removed_at) == 1
    with sf() as s:
        ids_a = {d.id for d in s.scalars(select(Dependency).where(Dependency.instance_id == a))}
        assert ids_a and all(d.instance_id == a for d in s.scalars(select(Dependency).where(Dependency.id.in_(ids_a))))


async def test_concurrent_scan_conflict(sf, fixdir):
    iid = mk_instance(sf, source="fixture", fixture_dir=str(fixdir), lat=0.05)
    mgr = manager(sf)
    sid = await mgr.start(iid, "full")
    with pytest.raises(ScanConflictError):
        await mgr.start(iid, "incremental")
    await mgr.wait(sid)
    assert scan_row(sf, sid).status == "succeeded"
    await run_scan(mgr, iid, "incremental")  # slot freed afterwards


async def test_cancellation(sf, fixdir):
    iid = mk_instance(sf, source="fixture", fixture_dir=str(fixdir), lat=0.15, concurrency=1)
    mgr = manager(sf)
    sid = await mgr.start(iid, "full")
    await asyncio.sleep(0.4)
    mgr.request_cancel(sid)
    await mgr.wait(sid)
    sc = scan_row(sf, sid)
    assert sc.status == "cancelled" and sc.complete is False and sc.assets_removed == 0
    assert sc.packages_scanned < 3
    assert not mgr.is_active(iid)


async def test_shutdown_marks_interrupted(sf, fixdir):
    iid = mk_instance(sf, source="fixture", fixture_dir=str(fixdir), lat=0.2)
    mgr = manager(sf)
    sid = await mgr.start(iid, "full")
    await asyncio.sleep(0.1)
    await mgr.shutdown()
    assert scan_row(sf, sid).status == "interrupted"


async def test_unknown_asset_type_stored_as_is(sf, fixdir):
    import json
    p = fixdir / "packages/AcmeCore/assets.json"
    data = json.loads(p.read_text())
    data["assets"].append({"qualified_name": "acme.core.x:thing", "asset_type": "weirdNewType", "checksum": "z"})
    p.write_text(json.dumps(data))
    iid = mk_instance(sf, source="fixture", fixture_dir=str(fixdir))
    await run_scan(manager(sf), iid)
    assert assets(sf, iid)[("AcmeCore", "acme.core.x:thing")].asset_type == "weirdNewType"


async def test_late_package_resolves_earlier_unresolved(sf, fixdir):
    """processOrder -> acme.legacy.billing:charge is unresolved; a later scan adds it."""
    import json
    iid = mk_instance(sf, source="fixture", fixture_dir=str(fixdir))
    mgr = manager(sf)
    await run_scan(mgr, iid, "full")
    p = fixdir / "packages/AcmeCore/assets.json"
    data = json.loads(p.read_text())
    data["assets"].append({"qualified_name": "acme.legacy.billing:charge", "asset_type": "flow", "checksum": "b1"})
    p.write_text(json.dumps(data))
    ck = fixdir / "packages/AcmeCore/checksums.json"
    c = json.loads(ck.read_text())
    c["checksums"].append({"qualified_name": "acme.legacy.billing:charge", "asset_type": "flow", "checksum": "b1"})
    ck.write_text(json.dumps(c))
    await run_scan(mgr, iid, "incremental")
    with sf() as s:
        unresolved = s.scalar(select(func.count()).select_from(Dependency).where(Dependency.target_asset_id.is_(None)))
        assert unresolved == 0
        charge = s.scalar(select(Asset.id).where(Asset.qualified_name == "acme.legacy.billing:charge"))
        assert s.scalar(select(func.count()).select_from(Dependency).where(Dependency.target_asset_id == charge)) == 1


async def test_listing_activity_is_persisted_and_listing_times_out(tmp_path):
    """A stalled server must show what the scan is waiting on, then fail fast with an error."""
    import asyncio

    from sqlalchemy import select

    from app.database.models import Scan, ScanError

    class Stalled:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def list_packages(self):
            await asyncio.sleep(30)

    from app.database.database import create_db_engine, make_session_factory, run_migrations
    from app.database.models import IntegrationServerInstance
    from app.services.scan_service import ScanManager

    engine = create_db_engine(tmp_path / "t.db")
    run_migrations(engine)
    sf = make_session_factory(engine)
    with sf() as s:
        inst = IntegrationServerInstance(
            name="x", host="h", port=1, protocol="http", username="u",
            scan_config={"listing_timeout_s": 0.2, "retries": 0},
        )
        s.add(inst)
        s.commit()
        iid = inst.id
    mgr = ScanManager(sf, lambda _i: Stalled())
    sid = await mgr.start(iid, "full")
    seen_activity = None
    for _ in range(100):
        await asyncio.sleep(0.02)
        with sf() as s:
            scan = s.get(Scan, sid)
            if scan.status == "running" and (scan.progress or {}).get("activity"):
                seen_activity = scan.progress["activity"]
            if scan.status not in ("queued", "running"):
                break
    assert seen_activity and seen_activity.startswith("list_packages")
    with sf() as s:
        assert s.get(Scan, sid).status == "failed"
        err = s.scalars(select(ScanError).where(ScanError.scan_id == sid)).first()
        assert err is not None and err.category == "timeout"


async def test_cancel_aborts_inflight_call_from_another_thread(tmp_path):
    """Cancel must interrupt a server call that is already waiting, even when requested from a worker thread."""
    import asyncio
    import threading

    from app.database.database import create_db_engine, make_session_factory, run_migrations
    from app.database.models import IntegrationServerInstance, Scan
    from app.services.scan_service import ScanManager

    class Hang:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def list_packages(self):
            await asyncio.sleep(60)

    engine = create_db_engine(tmp_path / "c.db")
    run_migrations(engine)
    sf = make_session_factory(engine)
    with sf() as s:
        inst = IntegrationServerInstance(name="x", host="h", port=1, protocol="http", username="u", scan_config={})
        s.add(inst)
        s.commit()
        iid = inst.id
    mgr = ScanManager(sf, lambda _i: Hang())
    sid = await mgr.start(iid, "full")
    await asyncio.sleep(0.2)  # now blocked inside list_packages
    t = threading.Thread(target=mgr.request_cancel, args=(sid,))
    t.start()
    await asyncio.wait_for(mgr.wait(sid), 5)  # would take 60s if the call were not aborted
    t.join()
    with sf() as s:
        assert s.get(Scan, sid).status == "cancelled"


def test_package_include_exclude_patterns():
    from app.scanner.inventory_source import PackageInfo
    from app.services.scan_service import _filter_packages

    pk = [PackageInfo(name=n) for n in ("WmPublic", "WmART", "AcmeOrders", "AcmeCore", "Other")]
    names = lambda r: [p.name for p in r]  # noqa: E731
    assert names(_filter_packages(pk, {})) == ["WmPublic", "WmART", "AcmeOrders", "AcmeCore", "Other"]
    assert names(_filter_packages(pk, {"packages_exclude": ["Wm*"]})) == ["AcmeOrders", "AcmeCore", "Other"]
    assert names(_filter_packages(pk, {"packages_include": "Acme*"})) == ["AcmeOrders", "AcmeCore"]
    assert names(_filter_packages(pk, {"packages_include": ["Acme*"], "packages_exclude": ["*Core"]})) == ["AcmeOrders"]


async def test_shutdown_from_ui_cancels_and_never_removes(sf, fixdir):
    """cancel_all() then shutdown(): the scan ends through the normal cancel path, nothing is marked removed."""
    iid = mk_instance(sf, source="fixture", fixture_dir=str(fixdir))
    mgr = manager(sf)
    await run_scan(mgr, iid)
    with sf() as s, s.begin():
        s.get(IntegrationServerInstance, iid).scan_config = {
            "source": "fixture", "fixture_dir": str(fixdir), "lat": 0.2}
    sid = await mgr.start(iid, "full")
    await asyncio.sleep(0.3)
    mgr.cancel_all()
    await mgr.shutdown()
    row = scan_row(sf, sid)
    assert (row.status, row.complete, row.assets_removed) == ("cancelled", False, 0)
    with sf() as s:
        assert not s.scalar(select(func.count()).select_from(Asset).where(Asset.removed_at.is_not(None)))


async def test_a_scan_being_created_during_shutdown_is_cancelled(sf, fixdir):
    mgr = manager(sf)
    iid = mk_instance(sf, source="fixture", fixture_dir=str(fixdir), lat=0.2)
    starting = asyncio.ensure_future(mgr.start(iid, "full"))
    await asyncio.sleep(0)  # the scan row is being written in a worker thread
    mgr.cancel_all()
    sid = await starting
    await mgr.shutdown()
    assert scan_row(sf, sid).status == "cancelled"
    with pytest.raises(ScanConflictError):
        await mgr.start(iid, "full")


# ---------------------------------------------------------------- bounded growth, dependency refresh
async def test_scan_errors_kept_only_for_the_newest_scans(sf, fixdir, monkeypatch):
    monkeypatch.setattr(scan_service, "SCAN_ERRORS_KEEP", 2)
    iid = mk_instance(sf, source="fixture", fixture_dir=str(fixdir))
    other = mk_instance(sf, "B", source="fixture", fixture_dir=str(fixdir))
    mgr = manager(sf)
    first_other = await run_scan(mgr, other)
    sids = [await run_scan(mgr, iid) for _ in range(4)]
    with sf() as s:
        with_errors = set(s.scalars(select(ScanError.scan_id)))
    assert with_errors == {first_other, *sids[-2:]}
    assert [scan_row(sf, i).extraction_errors for i in sids] == [2, 2, 2, 2]  # scan rows and counters stay


async def test_failed_error_pruning_keeps_the_scan_result(sf, fixdir, monkeypatch):
    def boom(*_a):
        raise RuntimeError("no")

    monkeypatch.setattr(scan_service, "_prune_scan_errors", boom)
    iid = mk_instance(sf, source="fixture", fixture_dir=str(fixdir))
    sid = await run_scan(manager(sf), iid)
    assert scan_row(sf, sid).status == "succeeded"


async def test_withdrawn_dependent_drops_its_edge(sf, fixdir):
    iid = mk_instance(sf, source="fixture", fixture_dir=str(fixdir))
    mgr = manager(sf)
    await run_scan(mgr, iid)
    p = fixdir / "packages/AcmeOrders/assets.json"
    data = json.loads(p.read_text())
    po = next(a for a in data["assets"] if a["qualified_name"] == "acme.orders.flows:processOrder")
    po["dependents"], po["checksum"] = [], "o-po-new"  # only processOrder changes; the trigger is not re-read
    p.write_text(json.dumps(data))

    def has_edge():
        with sf() as s:
            ids = {a.qualified_name: a.id for a in s.scalars(select(Asset))}
            edge = (ids["acme.orders.triggers:orderTrigger"], ids["acme.orders.flows:processOrder"])
            return edge in {(d.source_asset_id, d.target_asset_id) for d in s.scalars(select(Dependency))}

    assert has_edge()
    await run_scan(mgr, iid, "incremental")
    assert not has_edge()


def test_refresh_reads_reported_by_once_not_per_chunk(sf):
    iid = mk_instance(sf)
    statements = []
    engine = sf.kw["bind"]

    def record(_conn, _cur, statement, parameters, *_a):
        if "evidence" in statement and "JSON" in statement.upper():
            statements.append(statement)

    event.listen(engine, "before_cursor_execute", record)
    try:
        scan_service._refresh_dependencies(sf, iid, None, [f"id{i}" for i in range(1000)], [], 0)
    finally:
        event.remove(engine, "before_cursor_execute", record)
    assert len(statements) <= 1
