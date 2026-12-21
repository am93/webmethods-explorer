"""Code scan progress: moves from the first package, no N/N flash, cancel during the change check, and live
progress while the final save holds the database."""
from __future__ import annotations

import asyncio
import threading
import time
from types import SimpleNamespace

from sqlalchemy import select
from test_folder_hardening import mkpkg, run, setup_db
from test_folder_source import w

from app.api.scans import _live_out
from app.database.models import Dependency, Package, Scan
from app.scanner import code_analysis
from app.services import scan_service

PKGS = ("A1", "B2", "C3")


def make_tree(root):
    """Three packages; each has a trigger-like node that names a service of the next package."""
    for i, name in enumerate(PKGS):
        nxt = PKGS[(i + 1) % len(PKGS)].lower()
        mkpkg(root, name, {f"{name.lower()}.svc:run": []})
        w(root / name / "ns" / name.lower() / "trg" / "node.ndf",
          '<Values version="2.0"><value name="node_type">trigger</value>'
          f'<value name="svc">{nxt}.svc:run</value></Values>')


def code_state(sf, iid):
    with sf() as s:
        deps = sorted(s.scalars(select(Dependency.id).where(
            Dependency.instance_id == iid, Dependency.evidence_source == "local_folder:code_text")))
        raws = {n: (r or {}).get("code_scan") for n, r in s.execute(
            select(Package.name, Package.raw).where(Package.instance_id == iid))}
    return deps, raws


def block_fingerprint(monkeypatch, package: str):
    """package_fingerprint of ``package`` blocks until ``release`` is set; returns (entered, release, calls)."""
    entered, release, calls = threading.Event(), threading.Event(), []
    real = code_analysis.package_fingerprint

    def fp(pkg_dir, assets):
        calls.append(pkg_dir.name)
        if pkg_dir.name == package:
            entered.set()
            release.wait(10)
        return real(pkg_dir, assets)

    monkeypatch.setattr(code_analysis, "package_fingerprint", fp)
    return entered, release, calls


async def wait_until(cond, timeout=5.0):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if cond():
            return True
        await asyncio.sleep(0.02)
    return cond()


async def test_code_scan_reports_progress_before_last_package_is_checked(tmp_path, monkeypatch):
    root = tmp_path / "P"
    make_tree(root)
    engine, sf, iid, mgr = setup_db(tmp_path, root, concurrency=4)
    assert (await run(mgr, sf, iid)).status == "succeeded"
    first = await run(mgr, sf, iid, "code")
    assert first.status == "succeeded" and first.dependencies_discovered == 3

    writes: list[dict] = []
    real_write = scan_service._write_progress

    def spy(sf_, run_, snap):
        writes.append(dict(snap[1]))
        return real_write(sf_, run_, snap)

    monkeypatch.setattr(scan_service, "_write_progress", spy)
    entered, release, _ = block_fingerprint(monkeypatch, PKGS[-1])
    sid = await mgr.start(iid, "code", None)
    try:
        assert await asyncio.to_thread(entered.wait, 5)
        live = mgr._by_scan[sid]
        # the last package is still being checked, yet the others already count as done
        assert await wait_until(lambda: live.packages_done >= 1)
        assert live.packages_done < len(PKGS) and live.packages_total == len(PKGS)
        assert live.activity and live.activity.startswith("searching code in ")
    finally:
        release.set()
    await mgr.wait(sid)
    with sf() as s:
        scan = s.get(Scan, sid)
    assert scan.status == "succeeded" and scan.dependencies_discovered == 3
    assert scan.progress["packages_done"] == len(PKGS)
    code = [p for p in writes if p["phase"] == "code analysis"]
    assert code and code[0]["packages_done"] == 0  # starts at 0/N: no N/N flash
    engine.dispose()


async def test_cancel_during_change_check_writes_nothing_and_stops(tmp_path, monkeypatch):
    root = tmp_path / "P"
    make_tree(root)
    engine, sf, iid, mgr = setup_db(tmp_path, root, concurrency=1)
    await run(mgr, sf, iid)
    assert (await run(mgr, sf, iid, "code")).status == "succeeded"
    before = code_state(sf, iid)
    assert len(before[0]) == 3 and all(before[1].values())

    entered, release, calls = block_fingerprint(monkeypatch, PKGS[1])
    sid = await mgr.start(iid, "code", None)
    try:
        assert await asyncio.to_thread(entered.wait, 5)
        mgr.request_cancel(sid)
        await asyncio.sleep(0.05)
    finally:
        release.set()
    await mgr.wait(sid)
    with sf() as s:
        assert s.get(Scan, sid).status == "cancelled"
    assert PKGS[2] not in calls  # the change check stops at the next package
    assert code_state(sf, iid) == before  # previous code references and fingerprints kept as they were
    engine.dispose()


async def test_live_progress_is_served_while_the_save_holds_the_database(tmp_path, monkeypatch):
    root = tmp_path / "P"
    make_tree(root)
    engine, sf, iid, mgr = setup_db(tmp_path, root)
    await run(mgr, sf, iid)
    mgr.heartbeat_s = 0.05

    entered, release = threading.Event(), threading.Event()
    real_store = scan_service.store_dependencies

    def slow_store(*a, **k):  # inside the save transaction, after the old references were deleted
        entered.set()
        release.wait(10)
        return real_store(*a, **k)

    monkeypatch.setattr(scan_service, "store_dependencies", slow_store)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(scan_manager=mgr)))
    sid = await mgr.start(iid, "code", None)
    try:
        assert await asyncio.to_thread(entered.wait, 5)
        with sf() as s:
            row = s.get(Scan, sid)
            assert row.status == "running"
            row_progress = dict(row.progress)
        # the phase text was saved before the transaction started
        assert row_progress["activity"].startswith("saving 3 code references")
        await asyncio.sleep(0.3)  # several heartbeats: their writes wait for the lock, the live copy moves on
        with sf() as s:
            row = s.get(Scan, sid)
            assert row.progress == row_progress  # the row cannot change while the save runs
            out = _live_out(request, row)
            assert not s.dirty  # the row itself is never touched
        assert out.status == "running"
        assert out.progress["updated_at"] > row_progress["updated_at"]
        assert out.progress["activity"].startswith("saving 3 code references")
        assert out.progress["packages_done"] == len(PKGS)
    finally:
        release.set()
    await mgr.wait(sid)
    assert mgr.live_snapshot(sid) is None
    with sf() as s:
        row = s.get(Scan, sid)
        out = _live_out(request, row)
    assert row.status == "succeeded" and row.dependencies_discovered == 3
    assert out.progress == row.progress and out.dependencies_discovered == 3
    engine.dispose()
