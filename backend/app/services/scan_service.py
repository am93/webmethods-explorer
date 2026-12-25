"""Scan engine: one ScanManager per app, one active scan per instance.

Semantics (see docs/API_CONTRACT.md "Scans"):

* kinds: ``full`` re-reads every asset (no checksum shortcut) and is the ONLY kind that can
  mark assets removed; ``incremental`` skips assets whose server checksum is unchanged;
  ``package`` is incremental for a single package.
* per-package DB transaction: a failing package records a ``scan_error`` and the scan ends
  ``partial``; whatever was stored before stays untouched.
* ``removed_at`` is set only when kind=full AND the scan ended ``succeeded`` (every package
  and the dependency stage completed, not cancelled). Such a scan has ``complete=true``.
  Asset-level extraction problems (extraction_error / references_error / ...) do NOT make a
  scan partial: the listing is still complete; they are counted in ``extraction_errors``.
* dependencies are resolved AFTER all packages are stored so cross-package targets exist.
* counters: ``assets_discovered`` = newly created assets, ``assets_updated`` = existing assets
  whose checksum changed, ``assets_unchanged`` = existing assets with identical checksum.
* blocking SQLite work runs via ``asyncio.to_thread`` with sync sessions.
* packages are read in parallel (``scan_config.concurrency``, default 4, 1..16). Thread-safety rules:
  files are read/parsed with NO database transaction open; every database WRITE of a scan goes through
  ``_Run.db_lock`` (one writer at a time, so no ``database is locked``); shared ``_Run`` state is mutated
  only on the event loop (worker threads work on private objects and return them); per-package results
  are merged in LISTING order after all packages finished, so a parallel scan stores exactly what a
  sequential one does.
"""
# ruff: noqa: E501
from __future__ import annotations

import asyncio
import fnmatch
import hashlib
import inspect
import logging
import os
import threading
import time
from collections.abc import Awaitable, Callable
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from time import perf_counter
from typing import Any, TypeVar

from fastapi import FastAPI
from sqlalchemy import delete, exists, func, select, update
from sqlalchemy.orm import Session, sessionmaker

from app.database.models import (
    Asset,
    AssetTicket,
    Dependency,
    IntegrationServerInstance,
    Package,
    Scan,
    ScanError,
    new_id,
    utcnow,
)
from app.dependencies.resolver import RawRef, resolve_references, store_dependencies
from app.scanner.asset_scanner import split_qualified_name
from app.scanner.asset_types import REGISTRY, UNKNOWN_TYPE
from app.scanner.change_log import parse_change_log
from app.scanner.fixture_source import FixtureInventorySource
from app.scanner.folder_source import FolderInventorySource, ScanStopped
from app.scanner.inventory_source import (
    AssetKey,
    InventorySource,
    PackageInfo,
    RawAsset,
    SourceError,
)
from app.scanner.package_scanner import fetch_package
from app.security import is_network_path
from app.services.cache_service import TTLCache
from app.services.scan_config import parse_concurrency

log = logging.getLogger("wm_explorer.scan")
T = TypeVar("T")

# dependency discovery methods produced by an inventory source (replaced on rescan)
_SOURCE_METHODS = ("server_reported", "static")
KINDS = ("full", "incremental", "package", "code", "code_incremental")
CODE_KINDS = ("code", "code_incremental")  # text search only; optionally one package (target_package)
SCAN_ERRORS_KEEP = 20  # scans per instance whose scan_error rows are kept; the scan rows themselves stay
ACTIVE_STATUSES = ("queued", "running")
SourceFactory = Callable[[IntegrationServerInstance], "InventorySource | Awaitable[InventorySource]"]


class ScanConflictError(Exception):
    """A scan is already queued/running for the instance (HTTP 409)."""


class InstanceNotFoundError(Exception):
    pass


class ScanNotFoundError(Exception):
    pass


class ScanNotActiveError(Exception):
    """Cancel requested for a scan that is not running in this process (HTTP 409)."""


# ----------------------------------------------------------------- default source factory


def default_source_factory(app: FastAPI) -> SourceFactory:
    def build(instance: IntegrationServerInstance) -> InventorySource:
        cfg = instance.scan_config or {}
        if cfg.get("source") == "fixture":
            fixture_dir = cfg.get("fixture_dir")
            if not fixture_dir:
                raise SourceError("scan_config.fixture_dir is required for source=fixture", retryable=False)
            return FixtureInventorySource(Path(fixture_dir), latency_s=float(cfg.get("fixture_latency_s", 0)))
        if cfg.get("source") == "folder":
            folder = str(cfg.get("folder_path") or "").strip()
            if not folder:
                raise SourceError("scan_config.folder_path is required for source=folder", retryable=False)
            folder = os.path.expanduser(folder)  # instances saved before ~ was expanded on save
            if is_network_path(folder):
                raise SourceError("Network (UNC) paths are not accepted: use a local or mapped drive", retryable=False)
            return FolderInventorySource(Path(folder), analyze_code=bool(cfg.get("analyze_code")))
        raise SourceError(
            "this instance is not a local-folder instance (scan_config.source must be 'folder')", retryable=False
        )

    return build


# ----------------------------------------------------------------- sync DB layer


def _chunks(seq: list[Any], n: int = 400):
    for i in range(0, len(seq), n):
        yield seq[i : i + n]


def _create_scan(sf: sessionmaker[Session], instance_id: str, kind: str, package: str | None):
    with sf() as s, s.begin():
        inst = s.get(IntegrationServerInstance, instance_id)
        if inst is None:
            raise InstanceNotFoundError(instance_id)
        busy = s.scalar(
            select(Scan.id).where(Scan.instance_id == instance_id, Scan.status.in_(ACTIVE_STATUSES)).limit(1)
        )
        if busy:
            raise ScanConflictError(instance_id)
        scan = Scan(id=new_id(), instance_id=instance_id, kind=kind, status="queued", target_package=package)
        s.add(scan)
        s.flush()
        s.expunge(inst)
        return scan.id, inst


@dataclass
class Counters:
    packages_scanned: int = 0
    assets_discovered: int = 0
    assets_updated: int = 0
    assets_unchanged: int = 0
    assets_removed: int = 0
    dependencies_discovered: int = 0
    unresolved_references: int = 0
    extraction_errors: int = 0
    api_errors: int = 0

    def add(self, other: dict[str, int]) -> None:
        for k, v in other.items():
            setattr(self, k, getattr(self, k) + v)


@dataclass
class ErrorRec:
    category: str
    message: str
    package_name: str | None = None
    asset_name: str | None = None
    phase: str | None = None


def _insert_errors(s: Session, scan_id: str, instance_id: str, errors: list[ErrorRec]) -> None:
    for e in errors:
        s.add(ScanError(scan_id=scan_id, instance_id=instance_id, package_name=e.package_name,
                        asset_name=e.asset_name, phase=e.phase, category=e.category, message=e.message[:4000]))  # fmt: skip


def _write_scan(sf, scan_id: str, counters: Counters | dict[str, int] | None = None, **fields: Any) -> None:
    with sf() as s, s.begin():
        values = dict(fields)
        if counters is not None:
            values.update(counters if isinstance(counters, dict) else asdict(counters))
        s.execute(update(Scan).where(Scan.id == scan_id).values(**values))


Snapshot = tuple[dict[str, int], dict[str, Any]]  # (counters, progress) copied on the event loop


def _write_progress(sf, run, snap: Snapshot) -> None:
    """Heartbeat / progress write; dropped once the final state has been written.

    ``snap`` was taken on the event loop: this runs in a worker thread and must not read live run state
    (sets/dicts the loop is changing)."""
    with run.write_lock:
        if not run.closed:
            _write_scan(sf, run.scan_id, snap[0], progress=snap[1])


def _write_final(sf, run, snap: Snapshot, **fields: Any) -> None:
    with run.write_lock:
        run.closed = True
        _write_scan(sf, run.scan_id, snap[0], progress=snap[1], **fields)


def _add_errors(sf, scan_id: str, instance_id: str, errors: list[ErrorRec]) -> None:
    with sf() as s, s.begin():
        _insert_errors(s, scan_id, instance_id, errors)


def _prune_scan_errors(sf, instance_id: str) -> None:
    with sf() as s, s.begin():
        newest = (select(Scan.id).where(Scan.instance_id == instance_id)
                  .order_by(Scan.started_at.desc(), Scan.id.desc()).limit(SCAN_ERRORS_KEEP))  # fmt: skip
        s.execute(delete(ScanError).where(ScanError.instance_id == instance_id, ScanError.scan_id.not_in(newest)))


def _load_known_checksums(sf, instance_id: str, package: str) -> dict[AssetKey, str]:
    """Server-origin checksums of clean assets; only these may justify skipping a re-read."""
    out: dict[AssetKey, str] = {}
    with sf() as s:
        rows = s.execute(
            select(Asset.qualified_name, Asset.asset_type, Asset.checksum, Asset.source,
                   Asset.extraction_status, Asset.references_error, Asset.dependents_error)
            .where(Asset.instance_id == instance_id, Asset.package_name == package)
        )  # fmt: skip
        for qn, typ, ck, src, st, re_, de_ in rows:
            if ck and st == "ok" and not re_ and not de_ and (src or {}).get("checksum_origin") == "server":
                out[(qn, typ)] = ck
    return out


@dataclass
class PackageOutcome:
    package: str
    counters: dict[str, int] = field(default_factory=dict)
    seen: set[tuple[str, str, str]] = field(default_factory=set)
    changed_ids: list[str] = field(default_factory=list)
    refs: list[RawRef] = field(default_factory=list)


def _apply_full(a: Asset, ra: RawAsset, now: datetime) -> None:
    ns, name = split_qualified_name(ra.qualified_name)
    a.namespace_path, a.name = ns, name
    a.subtype, a.display_name, a.description = ra.subtype, ra.display_name, ra.description
    a.visibility, a.deprecated, a.version, a.tags = ra.visibility, ra.deprecated, ra.version, ra.tags
    a.source, a.raw, a.checksum = ra.source, ra.raw, ra.checksum
    a.last_modified_at = ra.last_modified_at
    a.extraction_status, a.extraction_error = ra.extraction_status, ra.extraction_error
    a.references_error, a.dependents_error = ra.references_error, ra.dependents_error
    a.last_scanned_at, a.removed_at = now, None


def _store_change_info(s: Session, a: Asset, comment: str | None) -> None:
    info = parse_change_log(comment)
    a.last_change_date = info.last_date
    stored = set(s.scalars(select(AssetTicket.ticket).where(AssetTicket.asset_id == a.id)))
    if stored != set(info.tickets):
        s.execute(delete(AssetTicket).where(AssetTicket.asset_id == a.id))
        s.add_all(AssetTicket(asset_id=a.id, instance_id=a.instance_id, ticket=t) for t in info.tickets)


def _asset_errors(ra: RawAsset) -> list[ErrorRec]:
    base = dict(category="extraction", package_name=ra.package_name, asset_name=ra.qualified_name)
    out: list[ErrorRec] = []
    if ra.extraction_status == "error" or ra.extraction_error:
        out.append(ErrorRec(message=ra.extraction_error or "extraction failed", phase="extraction", **base))
    if ra.references_error:
        out.append(ErrorRec(message=ra.references_error, phase="references", **base))
    if ra.dependents_error:
        out.append(ErrorRec(message=ra.dependents_error, phase="dependents", **base))
    return out


def _persist_package(
    sf, instance_id: str, scan_id: str, info: PackageInfo, assets: list[RawAsset],
    warnings: list[tuple[str, str]], evidence_source: str, *, force: bool,
    discovery_method: str = "server_reported",
) -> PackageOutcome:
    """One transaction for the whole package (all-or-nothing)."""
    now = utcnow()
    out = PackageOutcome(info.name)
    c = dict.fromkeys(("assets_discovered", "assets_updated", "assets_unchanged",
                       "extraction_errors", "api_errors"), 0)  # fmt: skip
    with sf() as s, s.begin():
        pkg = s.scalar(select(Package).where(Package.instance_id == instance_id, Package.name == info.name))
        if pkg is None:
            pkg = Package(id=new_id(), instance_id=instance_id, name=info.name, first_seen_at=now)
            s.add(pkg)
        kept = (pkg.raw or {}).get("code_scan")  # what the last code scan recorded survives a normal scan
        pkg.version, pkg.enabled, pkg.description = info.version, info.enabled, info.description
        pkg.raw = {**(info.raw or {}), "code_scan": kept} if kept else info.raw
        pkg.last_scanned_at, pkg.removed_at = now, None
        s.flush()
        existing = {
            (a.qualified_name, a.asset_type): a
            for a in s.scalars(select(Asset).where(Asset.instance_id == instance_id, Asset.package_name == info.name))
        }
        errors: list[ErrorRec] = []
        for cat, msg in warnings:
            errors.append(ErrorRec(category=cat, message=msg, package_name=info.name, phase="warning"))
            c["api_errors" if cat == "api" else "extraction_errors"] += 1
        for ra in assets:
            key = (ra.qualified_name, ra.asset_type or "")
            a = existing.get(key)
            kept: list[Asset] = []  # known assets that could not be read this time (their type is unknown)
            if ra.extraction_status == "error" and key[1] == UNKNOWN_TYPE:
                kept = [r for (qn, _), r in existing.items() if qn == ra.qualified_name and r.removed_at is None]
            out.seen.update((info.name, ra.qualified_name, r.asset_type) for r in kept)
            if not kept:
                out.seen.add((info.name, *key))
            if ra.stub:
                if a is not None and a.checksum == ra.checksum:
                    a.last_scanned_at, a.removed_at = now, None
                    c["assets_unchanged"] += 1
                else:
                    errors.append(ErrorRec("extraction", "source returned an unchanged-stub for an asset "
                                           "that is not stored with that checksum", info.name, ra.qualified_name, "stub"))  # fmt: skip
                    c["extraction_errors"] += 1
                continue
            asset_errors = _asset_errors(ra)
            errors.extend(asset_errors)
            if asset_errors:
                c["extraction_errors"] += 1
            if ra.extraction_status == "error":
                # Keep previously extracted metadata; record only the failure.
                if not kept and a is None:
                    a = Asset(id=new_id(), instance_id=instance_id, package_id=pkg.id, package_name=info.name,
                              qualified_name=ra.qualified_name, asset_type=ra.asset_type or "", raw=ra.raw,
                              first_discovered_at=now)  # fmt: skip
                    a.namespace_path, a.name = split_qualified_name(ra.qualified_name)
                    s.add(a)
                    c["assets_discovered"] += 1
                else:
                    c["assets_unchanged"] += 1
                for row in kept or [a]:
                    row.extraction_status, row.extraction_error = "error", ra.extraction_error or "extraction failed"
                    row.references_error, row.dependents_error = ra.references_error, ra.dependents_error
                    row.last_scanned_at, row.removed_at = now, None
                continue
            is_new = a is None
            changed = is_new or a.checksum != ra.checksum
            if is_new:
                a = Asset(id=new_id(), instance_id=instance_id, package_id=pkg.id, package_name=info.name,
                          qualified_name=ra.qualified_name, asset_type=ra.asset_type or "", first_discovered_at=now)  # fmt: skip
                s.add(a)
                c["assets_discovered"] += 1
            elif changed:
                c["assets_updated"] += 1
            else:
                c["assets_unchanged"] += 1
            retry = (
                a.extraction_status != "ok" or a.references_error or a.dependents_error  # previously degraded
            ) and not is_new
            revived = (not is_new) and a.removed_at is not None  # came back after being removed
            a.package_id = pkg.id
            comment_changed = is_new or a.description != ra.description
            _apply_full(a, ra, now)
            if comment_changed:
                _store_change_info(s, a, ra.description)
            if changed or force or retry or revived:
                out.changed_ids.append(a.id)
                for e in ra.references:
                    out.refs.append(_raw_ref(ra, info.name, e, "references", a.id, evidence_source, discovery_method))
                for e in ra.dependents:
                    out.refs.append(_raw_ref(ra, info.name, e, "dependents", a.id, evidence_source, discovery_method))
        _insert_errors(s, scan_id, instance_id, errors)
    out.counters = c
    return out


def _raw_ref(
    ra: RawAsset, pkg: str, e, kind: str, owner_id: str, evidence_source: str,
    discovery_method: str = "server_reported",
) -> RawRef:
    return RawRef(
        owner_qualified_name=ra.qualified_name, owner_package=pkg, other_qualified_name=e.qualified_name,
        kind=kind, owner_type=ra.asset_type, other_type=e.asset_type, other_package=e.package,
        relationship_type=e.relationship_type, evidence_source=evidence_source,
        discovery_method=discovery_method, evidence={"reported_by": owner_id},
    )  # fmt: skip


def _refresh_dependencies(
    sf, instance_id: str, scan_id: str, changed_ids: list[str], refs: list[RawRef], new_assets: int
) -> tuple[int, int]:
    """Replace server-reported dependencies of changed assets; returns (inserted, unresolved)."""
    with sf() as s, s.begin():
        ours = (Dependency.instance_id == instance_id, Dependency.discovery_method.in_(_SOURCE_METHODS))
        for chunk in _chunks(changed_ids):
            s.execute(delete(Dependency).where(*ours, Dependency.source_asset_id.in_(chunk)))
        if changed_ids:
            # Edges reported by the TARGET ("dependents"). Read once: the JSON value has no index.
            reporter = Dependency.evidence["reported_by"].as_string()
            changed = set(changed_ids)
            rows = s.execute(select(Dependency.id, reporter).where(*ours, reporter != Dependency.source_asset_id))
            for chunk in _chunks([i for i, owner in rows if owner in changed]):
                s.execute(delete(Dependency).where(Dependency.id.in_(chunk)))
        result = resolve_references(s, instance_id, refs)
        inserted = store_dependencies(s, instance_id, result.dependencies, scan_id=scan_id)
        unresolved = result.unresolved_count
        _reresolve_unresolved(s, instance_id, scan_id)
    return inserted, unresolved


def _reresolve_unresolved(s: Session, instance_id: str, scan_id: str) -> None:
    """New assets may satisfy references that were unresolved earlier (other packages)."""
    rows = s.execute(
        select(Dependency, Asset)
        .join(Asset, Asset.id == Dependency.source_asset_id)
        .where(Dependency.instance_id == instance_id, Dependency.resolution_status == "unresolved",
               Dependency.target_asset_id.is_(None),
               Dependency.discovery_method.in_((*_SOURCE_METHODS, "inferred")),
               Asset.removed_at.is_(None))
    ).all()  # fmt: skip
    if not rows:
        return
    refs = [
        RawRef(owner_qualified_name=a.qualified_name, owner_package=a.package_name, owner_type=a.asset_type,
               other_qualified_name=d.target_ref or "", other_package=d.target_package,
               relationship_type=d.relationship_type, evidence_source=d.evidence_source,
               discovery_method=d.discovery_method,
               evidence={k: v for k, v in (d.evidence or {}).items() if k != "ambiguous_candidates"})
        for d, a in rows
    ]  # fmt: skip
    result = resolve_references(s, instance_id, refs)
    resolved = [d for d in result.dependencies if d.target_asset_id is not None]
    if not resolved:
        return
    store_dependencies(s, instance_id, resolved, scan_id=scan_id)
    s.flush()
    found = {(d.source_asset_id, d.relationship_type) for d in resolved}
    for d, _a in rows:
        # drop the stale unresolved row once a resolved edge to a same-named target exists
        if (d.source_asset_id, d.relationship_type) not in found:  # one query per row is too slow for all
            continue
        covered = s.scalar(
            select(
                exists().where(
                    Dependency.source_asset_id == d.source_asset_id,
                    Dependency.relationship_type == d.relationship_type,
                    Dependency.resolution_status == "resolved",
                    Dependency.target_asset_id.in_(
                        select(Asset.id).where(Asset.instance_id == instance_id,
                                               Asset.qualified_name == d.target_ref, Asset.removed_at.is_(None))
                    ),
                )
            )
        )  # fmt: skip
        if covered:
            s.delete(d)


def _code_searched_packages(sf, instance_id: str) -> dict[str, frozenset[str]]:
    """Packages a code scan has searched -> their Java services whose source was not found."""
    with sf() as s:
        return {
            name: frozenset((raw or {}).get("code_scan", {}).get("missing") or ())
            for name, raw in s.execute(select(Package.name, Package.raw).where(Package.instance_id == instance_id))
            if (raw or {}).get("code_scan")
        }


def _apply_code_notes(
    s: Session, instance_id: str, package: str, searched: set[str], missing: set[str], structural: set[str]
) -> None:
    """After a code search of ``package``: every asset that was searched loses the 'calls made from inside its
    code are not analysed' note; a Java service without a readable source gets a specific note instead. Other
    problem text of an asset is kept."""
    from app.scanner.folder_source import (
        JAVA_MISSING_MARK,
        JAVA_SOURCE_MISSING,
        LEGACY_TEXT_ONLY_MARK,
        NOT_ANALYSED_MARK,
        NOT_ANALYSED_PREFIX,
    )

    def ours(p: str) -> bool:
        return p.startswith(JAVA_MISSING_MARK) or (
            p.startswith(NOT_ANALYSED_PREFIX) and (NOT_ANALYSED_MARK in p or LEGACY_TEXT_ONLY_MARK in p))

    for chunk in _chunks(sorted(searched | missing)):
        rows = s.execute(select(Asset).where(
            Asset.instance_id == instance_id, Asset.package_name == package, Asset.removed_at.is_(None),
            Asset.qualified_name.in_(chunk), Asset.asset_type.not_in(structural))).scalars()
        for a in rows:
            keep = [p for p in (a.references_error or "").split("; ") if p and not ours(p)]
            if a.qualified_name in missing:
                keep.append(JAVA_SOURCE_MISSING)
            new = "; ".join(keep) or None
            if new != a.references_error:
                a.references_error = new


@dataclass
class _CodeSearch:
    """What a code search found; written by ``_code_save`` (nothing is written when ``cancelled``)."""

    refs: list[RawRef] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    results: dict[str, Any] = field(default_factory=dict)  # package -> PackageAnalysis
    fingerprints: dict[str, dict] = field(default_factory=dict)  # package -> what was searched
    analysed: list[str] = field(default_factory=list)
    structural: set[str] = field(default_factory=set)
    cancelled: bool = False


def _code_search(
    sf, instance_id: str, source, package_names: list[str], run: _Run | None = None,
    incremental: bool = False, workers: int = 1,
) -> _CodeSearch:
    """Optional text search of Java sources and non-flow node files for names of known assets.

    Reads files only, with NO open database transaction, so progress updates and other requests are never
    blocked; ``_code_save`` writes the results afterwards. Packages are checked for changes and searched by up
    to ``workers`` threads (read-only work); results are merged and counted in listing order, so progress moves
    as soon as the first package is done and the stored results stay deterministic.
    """
    from concurrent.futures import ThreadPoolExecutor

    from app.scanner.asset_types import REGISTRY as REG
    from app.scanner.code_analysis import (
        EVIDENCE_SOURCE,
        CodeAsset,
        PackageAnalysis,
        analyse_package_ex,
        package_fingerprint,
    )

    out = _CodeSearch(structural={REG.normalize("flow"), REG.normalize("record")})
    structural = out.structural
    package_assets: dict[str, list[CodeAsset]] = {}
    previous: dict[str, dict] = {}
    with sf() as s:  # short read-only session
        known = set(s.scalars(select(Asset.qualified_name).where(
            Asset.instance_id == instance_id, Asset.removed_at.is_(None))))
        for pname, praw in s.execute(select(Package.name, Package.raw).where(
                Package.instance_id == instance_id, Package.name.in_(package_names))):
            previous[pname] = dict((praw or {}).get("code_scan") or {})
        for pkg in package_names:
            rows = s.execute(select(Asset.qualified_name, Asset.asset_type, Asset.namespace_path, Asset.name)
                             .where(Asset.instance_id == instance_id, Asset.package_name == pkg,
                                    Asset.removed_at.is_(None))).all()
            package_assets[pkg] = [CodeAsset(qn, typ, nsp or "", name, typ in structural)
                                   for qn, typ, nsp, name in rows]
    known_fp = hashlib.sha256("\n".join(sorted(known)).encode()).hexdigest()
    if run is not None:
        run.packages_total, run.packages_done = len(package_names), 0

    def stopped() -> bool:
        return run is not None and (run.stop.is_set() or run.cancel.is_set())

    def work(pkg: str, pkg_dir) -> tuple[dict, PackageAnalysis | None]:  # worker thread: reads files only
        if stopped():
            raise ScanStopped("scan cancelled")
        fp = {"files": package_fingerprint(pkg_dir, package_assets.get(pkg, [])), "known": known_fp}
        if incremental and previous.get(pkg, {}).get("files") == fp["files"] \
                and previous[pkg].get("known") == known_fp:
            return fp, None  # nothing this search reads has changed since its last scan
        if stopped():
            raise ScanStopped("scan cancelled")
        return fp, analyse_package_ex(pkg_dir, package_assets.get(pkg, []), known)

    pool = ThreadPoolExecutor(max(1, workers), thread_name_prefix="wm-code")
    try:
        pending: list[tuple[int, str, object]] = []
        for n, pkg in enumerate(package_names, 1):
            pkg_dir = source.package_dir(pkg)
            pending.append((n, pkg, None if pkg_dir is None else pool.submit(work, pkg, pkg_dir)))
        for n, pkg, fut in pending:  # consumed in listing order: deterministic results and progress
            if run is not None:
                if stopped():
                    out.cancelled = True  # keep the previous results, write nothing
                    return out
                run.current_package = pkg
                run.activity, run.activity_since = f"searching code in {pkg}", time.monotonic()
            if fut is not None:
                try:
                    fp, res = fut.result()
                except ScanStopped:
                    out.cancelled = True
                    return out
                if res is not None:
                    out.fingerprints[pkg] = fp
                    out.results[pkg] = res
                    out.analysed.append(pkg)
                    out.warnings.extend(res.warnings)
                    for r in res.refs:
                        out.refs.append(RawRef(
                            owner_qualified_name=r.owner_qualified_name, owner_package=pkg, owner_type=r.owner_type,
                            other_qualified_name=r.target_qualified_name, relationship_type=r.relationship_type,
                            discovery_method="inferred", confidence="inferred", evidence_source=EVIDENCE_SOURCE,
                            evidence={"file": r.file, "line": r.line, **({"via": r.via} if r.via else {})},
                        ))
            if run is not None:
                run.packages_done = n
    finally:
        pool.shutdown(wait=True, cancel_futures=True)
    return out


def _code_save(sf, instance_id: str, scan_id: str, found: _CodeSearch) -> int:
    """Write what ``_code_search`` found in ONE transaction: a failure leaves the previous results intact."""
    from app.scanner.code_analysis import EVIDENCE_SOURCE

    with sf() as s, s.begin():
        s.execute(delete(Dependency).where(
            Dependency.instance_id == instance_id, Dependency.evidence_source == EVIDENCE_SOURCE,
            Dependency.source_package.in_(found.analysed),
            # an unreadable asset could not be searched: keep what was found in it before
            Dependency.source_asset_id.not_in(select(Asset.id).where(
                Asset.instance_id == instance_id, Asset.extraction_status == "error"))))
        for pname, res in found.results.items():
            _apply_code_notes(s, instance_id, pname, res.searched, res.missing_source, found.structural)
        for pname, fp in found.fingerprints.items():  # remember what was searched, for incremental code scans
            pk = s.scalar(select(Package).where(Package.instance_id == instance_id, Package.name == pname))
            if pk is not None and pname in found.results:
                pk.raw = {**(pk.raw or {}), "code_scan": {
                    **fp, "missing": sorted(found.results[pname].missing_source), "at": utcnow().isoformat()}}
        result = resolve_references(s, instance_id, found.refs)
        return store_dependencies(s, instance_id, [d for d in result.dependencies if d.target_asset_id],
                                  scan_id=scan_id)


def _invalidate_checksums(sf, ids: list[str]) -> None:
    """Dependency refresh failed: force these assets to look changed on the next scan."""
    with sf() as s, s.begin():
        for chunk in _chunks(ids):
            s.execute(update(Asset).where(Asset.id.in_(chunk)).values(checksum=None))


def _invalidate_instance_checksums(sf, instance_ids: set[str] | list[str]) -> None:
    """After an interrupted scan the dependency refresh may never have run: force a full re-read."""
    with sf() as s, s.begin():
        for iid in instance_ids:
            s.execute(update(Asset).where(Asset.instance_id == iid).values(checksum=None))


def _mark_removed(
    sf, instance_id: str, seen: set[tuple[str, str, str]], package_names: set[str],
    skipped_packages: frozenset[str] | set[str] = frozenset(),
    *, scan_id: str, refs: list[RawRef],
) -> tuple[int, int | None]:
    """Mark assets that are no longer there as removed.

    ``skipped_packages`` are packages that exist but were excluded from this scan: they are
    left alone. Edges from removed assets are deleted; edges that pointed at them become
    unresolved so no reader shows a link to something that is gone, then resolved again (in the same
    transaction): while the old copy was alive, a moved target was ambiguous. ``refs`` are this scan's
    references; the second value returned is how many source-reported ones are still unresolved, or None
    when nothing was removed.
    """
    now = utcnow()
    with sf() as s, s.begin():
        gone = [
            aid for aid, pkg, qn, typ in s.execute(
                select(Asset.id, Asset.package_name, Asset.qualified_name, Asset.asset_type)
                .where(Asset.instance_id == instance_id, Asset.removed_at.is_(None))
            ) if (pkg, qn, typ) not in seen and pkg not in skipped_packages
        ]  # fmt: skip
        for chunk in _chunks(gone):
            s.execute(update(Asset).where(Asset.id.in_(chunk)).values(removed_at=now))
            s.execute(delete(Dependency).where(Dependency.source_asset_id.in_(chunk)))
            s.execute(
                update(Dependency)
                .where(Dependency.target_asset_id.in_(chunk))
                .values(
                    target_ref=func.coalesce(
                        Dependency.target_ref,
                        select(Asset.qualified_name).where(Asset.id == Dependency.target_asset_id).scalar_subquery(),
                    ),
                    target_asset_id=None,
                    target_package=None,  # the old package must not restrict the new lookup
                    resolution_status="unresolved",
                )
            )
        s.execute(
            update(Package)
            .where(Package.instance_id == instance_id, Package.removed_at.is_(None),
                   Package.name.not_in(package_names | set(skipped_packages)))
            .values(removed_at=now)
        )  # fmt: skip
        if not gone:
            return 0, None
        _reresolve_unresolved(s, instance_id, scan_id)
        # references that were never stored (ambiguous code references, inverted "dependents" entries)
        result = resolve_references(s, instance_id, refs)
        store_dependencies(s, instance_id, [d for d in result.dependencies if d.target_asset_id], scan_id=scan_id)
        unresolved = sum(1 for d in result.dependencies
                         if d.target_asset_id is None and d.discovery_method in _SOURCE_METHODS)  # fmt: skip
        return len(gone), unresolved


def _recover_interrupted(sf) -> int:
    with sf() as s:
        stuck = set(s.scalars(select(Scan.instance_id).where(Scan.status.in_(ACTIVE_STATUSES))))
    if stuck:
        _invalidate_instance_checksums(sf, stuck)
    with sf() as s, s.begin():
        res = s.execute(
            update(Scan).where(Scan.status.in_(ACTIVE_STATUSES))
            .values(status="interrupted", complete=False, ended_at=utcnow())
        )  # fmt: skip
        return res.rowcount or 0


# ----------------------------------------------------------------- manager


@dataclass
class _Run:
    scan_id: str
    instance: IntegrationServerInstance
    kind: str
    package: str | None
    cancel: asyncio.Event = field(default_factory=asyncio.Event)
    db_lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    write_lock: threading.Lock = field(default_factory=threading.Lock)  # serialises scan-row writes (threads)
    persist_failures: int = 0
    closed: bool = False  # set by the final write: later progress writes are dropped
    counters: Counters = field(default_factory=Counters)
    task: asyncio.Task | None = None
    packages_total: int = 0
    packages_done: int = 0
    current_package: str | None = None
    phase: str = "queued"
    activity: str | None = None
    activity_since: float = 0.0
    in_progress: set[str] = field(default_factory=set)
    loop: asyncio.AbstractEventLoop | None = None
    heartbeat: asyncio.Task | None = None
    failures: int = 0
    successes: int = 0
    seen: set[tuple[str, str, str]] = field(default_factory=set)
    changed_ids: list[str] = field(default_factory=list)
    refs: list[RawRef] = field(default_factory=list)
    concurrency: int = 1
    outcomes: dict[int, PackageOutcome] = field(default_factory=dict)  # listing index -> stored package
    timing: dict[str, float] = field(default_factory=dict)  # phase -> seconds (+ file counters)
    stop: threading.Event = field(default_factory=threading.Event)  # cancel flag for worker threads
    last_progress_mono: float = 0.0
    live: Snapshot | None = None  # latest snapshot, served by the API while the scan row may lag behind

    def add_time(self, key: str, seconds: float) -> None:
        self.timing[key] = self.timing.get(key, 0.0) + seconds  # event loop only

    @property
    def progress(self) -> dict[str, Any]:
        activity = self.activity
        if activity:
            activity = f"{activity} - {int(time.monotonic() - self.activity_since)}s"
        out = {"phase": self.phase, "packages_total": self.packages_total,
               "packages_done": self.packages_done, "current_package": self.current_package,
               "in_progress": sorted(self.in_progress), "activity": activity,
               "concurrency": self.concurrency,
               "updated_at": datetime.now(UTC).isoformat()}  # fmt: skip
        if self.timing:
            out["timing"] = {k: (round(v, 3) if isinstance(v, float) else v) for k, v in self.timing.items()}
        return out

    def snapshot(self) -> Snapshot:
        """Copy of counters + progress; call on the event loop only. Also published as ``live``: the copy is
        never changed afterwards, so API threads may read it while a long write holds the database."""
        snap = asdict(self.counters), self.progress
        self.live = snap
        return snap


def _category(exc: BaseException) -> str:
    if isinstance(exc, TimeoutError):
        return "timeout"
    cat = getattr(exc, "category", None)
    if cat in ("auth", "permission"):
        return "permission"
    if cat == "timeout":
        return "timeout"
    if cat == "extraction":
        return "extraction"
    return "api"


def _filter_packages(packages: list[PackageInfo], cfg: dict[str, Any]) -> list[PackageInfo]:
    """Apply scan_config ``packages_include`` / ``packages_exclude`` (fnmatch patterns, case-sensitive)."""
    def pats(key: str) -> list[str]:
        v = cfg.get(key) or []
        return [str(x) for x in ([v] if isinstance(v, str) else v) if str(x).strip()]

    inc, exc = pats("packages_include"), pats("packages_exclude")
    out = []
    for p in packages:
        if inc and not any(fnmatch.fnmatchcase(p.name, g) for g in inc):
            continue
        if any(fnmatch.fnmatchcase(p.name, g) for g in exc):
            continue
        out.append(p)
    return out


def _retryable(exc: BaseException) -> bool:
    if isinstance(exc, SourceError):
        return exc.retryable
    return _category(exc) not in ("permission",)


class ScanManager:
    heartbeat_s = 3.0

    def __init__(
        self,
        session_factory: sessionmaker[Session],
        source_factory: SourceFactory,
        *,
        cache: TTLCache | None = None,
        backoff_s: float = 0.5,
    ):
        self.sf = session_factory
        self.source_factory = source_factory
        self.cache = cache or TTLCache()
        self.backoff_s = backoff_s
        self._runs: dict[str, _Run | None] = {}  # instance_id -> run (None while reserving)
        self._by_scan: dict[str, _Run] = {}
        self.closing = False

    # -- public
    async def start(self, instance_id: str, kind: str, package: str | None = None) -> str:
        if kind not in KINDS:
            raise ValueError(f"kind must be one of {KINDS}")
        if kind == "package" and not package:
            raise ValueError("kind=package requires a package name")
        if kind not in ("package", *CODE_KINDS):
            package = None
        if self.closing or instance_id in self._runs:
            raise ScanConflictError(instance_id)
        self._runs[instance_id] = None  # reserve the slot before awaiting
        try:
            scan_id, instance = await asyncio.to_thread(
                _create_scan, self.sf, instance_id, kind, package
            )
        except BaseException:
            self._runs.pop(instance_id, None)
            raise
        run = _Run(scan_id, instance, kind, package)
        run.loop = asyncio.get_running_loop()
        self._runs[instance_id] = run
        self._by_scan[scan_id] = run
        run.task = asyncio.create_task(self._run(run), name=f"scan-{scan_id}")
        if self.closing:  # shutdown was accepted while the scan row was being written
            self.request_cancel(scan_id)
        return scan_id

    def request_cancel(self, scan_id: str) -> None:
        run = self._by_scan.get(scan_id)
        if run is None:
            raise ScanNotActiveError(scan_id)

        run.stop.set()  # threading.Event: worker threads reading files stop at the next asset

        def _apply() -> None:
            run.cancel.set()  # wakes the race in _guarded, aborting any in-flight server call
            run.phase = "cancelling"
            self._set_activity(run, "cancel requested - aborting in-flight server calls")
            asyncio.ensure_future(self._persist_activity(run, force=True))

        # Called from a FastAPI worker thread: asyncio primitives are not thread-safe.
        if run.loop is not None and run.loop.is_running():
            run.loop.call_soon_threadsafe(_apply)
        else:
            _apply()

    def is_active(self, instance_id: str) -> bool:
        return instance_id in self._runs

    def live_snapshot(self, scan_id: str) -> Snapshot | None:
        """(counters, progress) of a scan running in this process, newer than its row while a long write holds
        the database; None once the final state is written (or for a scan not running here)."""
        run = self._by_scan.get(scan_id)
        if run is None or run.closed:
            return None
        return run.live

    async def wait(self, scan_id: str) -> None:
        run = self._by_scan.get(scan_id)
        if run is not None and run.task is not None:
            await asyncio.gather(run.task, return_exceptions=True)

    def cancel_all(self) -> None:
        """Cancel every scan and accept no new one (the app is shutting down)."""
        self.closing = True
        for scan_id in list(self._by_scan):
            self.request_cancel(scan_id)

    async def shutdown(self, grace_s: float = 5.0) -> None:
        """Interrupt running scans (their task marks them ``interrupted``). Scans already asked to cancel get
        ``grace_s`` seconds to end as ``cancelled`` first."""
        runs = [r for r in self._by_scan.values() if r.task and not r.task.done()]
        cancelling = [r.task for r in runs if r.stop.is_set()]
        if cancelling:
            await asyncio.wait(cancelling, timeout=grace_s)
        for r in runs:
            r.stop.set()  # worker threads stop at the next asset, so they do not keep the process alive
        tasks = [r.task for r in runs if not r.task.done()]
        for t in tasks:
            t.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)

    # -- internals
    async def _db(self, fn: Callable[..., T], *args: Any, **kw: Any) -> T:
        return await asyncio.to_thread(fn, *args, **kw)

    async def _guarded(self, run: _Run, call: Callable[[], Awaitable[T]], label: str) -> T:
        cfg = run.instance.scan_config or {}
        attempts = int(cfg.get("retries", 2)) + 1
        timeout = float(cfg.get("call_timeout_s", 600))
        if label in ("list_packages", "list_asset_types"):
            # Listing is a single small call: fail fast on a stalled server instead of waiting minutes.
            timeout = min(timeout, float(cfg.get("listing_timeout_s", 120)))
        for i in range(attempts):
            if run.cancel.is_set():
                raise asyncio.CancelledError  # caught as cooperative cancel by callers
            self._set_activity(run, f"{label} (attempt {i + 1}/{attempts})")
            await self._persist_activity(run)
            try:
                return await self._race(run, call, timeout)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                if i == attempts - 1 or not _retryable(exc):
                    raise
                self._set_activity(run, f"{label} failed ({type(exc).__name__}); retrying")
                await self._persist_activity(run)
                log.warning("scan %s: %s failed (%s); retry %d", run.scan_id, label, exc, i + 1)
                await asyncio.sleep(self.backoff_s * (2**i))
        raise AssertionError("unreachable")

    @staticmethod
    def _set_activity(run: _Run, text: str | None) -> None:
        run.activity = text
        run.activity_since = time.monotonic()

    @staticmethod
    async def _race(run: _Run, call: Callable[[], Awaitable[T]], timeout: float) -> T:
        """Await ``call`` but give up immediately on cancel request, or after ``timeout`` seconds."""
        work = asyncio.ensure_future(call())
        stop = asyncio.ensure_future(run.cancel.wait())
        try:
            done, _ = await asyncio.wait({work, stop}, timeout=timeout, return_when=asyncio.FIRST_COMPLETED)
            if work in done:
                return work.result()
            if stop in done:
                raise asyncio.CancelledError  # callers treat this as cooperative cancel
            raise TimeoutError(f"no response from the server within {timeout:g}s")
        finally:
            for t in (work, stop):
                if not t.done():
                    t.cancel()
            await asyncio.gather(work, stop, return_exceptions=True)

    async def _heartbeat(self, run: _Run) -> None:
        """Refresh progress every few seconds so the UI can tell 'waiting' from 'dead'.

        The in-memory snapshot (served by the API) is refreshed on every tick, even while a progress write
        waits for a long transaction to release the database: that write runs as its own task and the next
        one is only started when it has finished."""
        write: asyncio.Task | None = None
        try:
            while True:
                await asyncio.sleep(self.heartbeat_s)
                run.snapshot()
                if (write is None or write.done()) and not run.db_lock.locked():
                    write = asyncio.create_task(self._persist_activity(run))
        finally:
            if write is not None and not write.done():
                write.cancel()

    async def _make_source(self, instance: IntegrationServerInstance) -> InventorySource:
        src = self.source_factory(instance)
        if inspect.isawaitable(src):
            src = await src
        return src

    async def _run(self, run: _Run) -> None:
        iid = run.instance.id
        try:
            await self._db(_write_scan, self.sf, run.scan_id, status="running", started_at=utcnow(),
                           progress=run.progress)  # fmt: skip
            try:  # here, not after the final write: a finished scan must free its slot and cache at once
                await self._db(_prune_scan_errors, self.sf, iid)
            except Exception:  # noqa: BLE001 - housekeeping must not fail a scan
                log.exception("could not prune old scan errors")
            run.heartbeat = asyncio.create_task(self._heartbeat(run))
            status = await self._execute(run)
        except asyncio.CancelledError:
            # task cancelled by shutdown(): leave a truthful terminal state
            if run.heartbeat:
                run.heartbeat.cancel()
            _write_final(self.sf, run, run.snapshot(), status="interrupted", complete=False, ended_at=utcnow())
            try:  # dependencies of this scan's assets may be missing: force a re-read next time
                _invalidate_instance_checksums(self.sf, [iid])
            except Exception:  # noqa: BLE001
                log.exception("could not invalidate checksums after interruption")
            raise
        except Exception as exc:  # noqa: BLE001 - last-resort: persist as failed
            log.exception("scan %s crashed", run.scan_id)
            err = ErrorRec(_category(exc), f"{type(exc).__name__}: {exc}", phase="scan")
            run.counters.api_errors += 1
            await self._db(_add_errors, self.sf, run.scan_id, iid, [err])
            status = "failed"
        try:
            if run.heartbeat:
                run.heartbeat.cancel()
            complete = status == "succeeded" and run.kind == "full"
            run.phase = "done"
            run.activity = None
            run.in_progress.clear()
            self._log_timing(run)
            await self._db(_write_final, self.sf, run, run.snapshot(), status=status, complete=complete,
                           ended_at=utcnow())
        finally:
            self._runs.pop(iid, None)
            self._by_scan.pop(run.scan_id, None)
            self.cache.invalidate_instance(iid)

    async def _persist_activity(self, run: _Run, *, force: bool = False) -> None:
        # While packages are scanned, routine activity updates are best effort: with several in flight they must not queue
        # up behind a long package write (that would stall the readers and pile up worker threads). The
        # heartbeat and the next state change refresh the persisted row within seconds anyway.
        if (not force and run.phase == "scanning"
                and (run.db_lock.locked() or time.monotonic() - run.last_progress_mono < 1.0)):
            return
        try:
            await self._persist_state(run)
        except Exception as exc:  # noqa: BLE001 - progress reporting must never fail a scan
            run.persist_failures += 1
            if run.persist_failures in (1, 10) or run.persist_failures % 100 == 0:
                log.warning("scan %s: could not save progress (%s, failure #%d)", run.scan_id,
                            type(exc).__name__, run.persist_failures)
            log.debug("could not persist scan activity", exc_info=True)

    async def _persist_state(self, run: _Run) -> None:
        async with run.db_lock:
            run.last_progress_mono = time.monotonic()
            await self._db(_write_progress, self.sf, run, run.snapshot())

    async def _execute(self, run: _Run) -> str:
        iid = run.instance.id
        cfg = run.instance.scan_config or {}
        source = await self._make_source(run.instance)
        guard: Callable[..., Awaitable[Any]] = lambda call, label: self._guarded(run, call, label)  # noqa: E731
        run.concurrency = parse_concurrency(cfg.get("concurrency"))
        if hasattr(source, "set_concurrency"):
            source.set_concurrency(run.concurrency)  # dedicated reader threads, apart from the DB pool
        if hasattr(source, "stop_event"):
            source.stop_event = run.stop
        try:
            async with source:
                run.phase = "listing"
                t_listing = perf_counter()
                await self._persist_activity(run, force=True)
                log.info("scan %s (%s): listing packages", run.scan_id, run.kind)
                packages = await guard(source.list_packages, "list_packages")
                log.info("scan %s: %d packages listed", run.scan_id, len(packages))
                listed_all = {p.name for p in packages}
                listing_warnings = list(getattr(source, "drain_warnings", lambda: [])())
                if listing_warnings:  # not tied to the first package scanned
                    await self._db(_add_errors, self.sf, run.scan_id, iid,
                                   [ErrorRec("extraction", w, phase="warning") for w in listing_warnings])  # fmt: skip
                try:
                    types = await self.cache.get_or_load(
                        iid, "asset_types", lambda: guard(source.list_asset_types, "list_asset_types")
                    )
                    REGISTRY.observe(types)
                except Exception as exc:  # noqa: BLE001 - informational only
                    log.warning("asset type listing failed: %s", exc)
                run.add_time("listing_s", perf_counter() - t_listing)
                packages = _filter_packages(packages, cfg)
                if hasattr(source, "code_searched"):
                    source.code_searched = await self._db(_code_searched_packages, self.sf, iid)
                if run.kind == "package" or (run.kind in CODE_KINDS and run.package):
                    packages = [p for p in packages if p.name == run.package]
                    if not packages:
                        raise SourceError(f"package {run.package!r} not reported by the server", retryable=False)
                run.packages_total = len(packages)
                run.phase = "scanning"
                run.activity = None
                await self._persist_state(run)
                if run.kind in CODE_KINDS:
                    # only the optional text search over what is already in the inventory
                    if not hasattr(source, "analyze_code"):
                        raise SourceError("code analysis needs a local-folder instance", retryable=False)
                    source.analyze_code = True
                else:
                    await self._scan_packages(run, source, packages)
                names = {p.name for p in packages}
                skipped = listed_all - names  # exist, but excluded by include/exclude or single-package scan
        except SourceError as exc:
            run.counters.api_errors += 1
            await self._db(_add_errors, self.sf, run.scan_id, iid,
                           [ErrorRec(_category(exc), str(exc), phase="listing")])  # fmt: skip
            return "failed"
        except asyncio.CancelledError:
            if not run.cancel.is_set():
                raise
            names, skipped = set(), set()  # cooperative cancel raised inside a guarded call
        except Exception as exc:  # noqa: BLE001
            run.counters.api_errors += 1
            await self._db(_add_errors, self.sf, run.scan_id, iid,
                           [ErrorRec(_category(exc), f"{type(exc).__name__}: {exc}", phase="listing")])  # fmt: skip
            return "failed"

        # Dependencies of everything committed so far - even when cancelled/partial -
        # otherwise unchanged checksums would hide the missing refresh forever.
        dep_ok = True
        if run.changed_ids or run.refs:
            run.phase = "dependencies"
            t_dep = perf_counter()
            try:
                inserted, unresolved = await self._db(
                    _refresh_dependencies, self.sf, iid, run.scan_id, run.changed_ids, run.refs,
                    run.counters.assets_discovered,
                )  # fmt: skip
                run.counters.dependencies_discovered += inserted
                run.counters.unresolved_references += unresolved
            except Exception as exc:  # noqa: BLE001
                dep_ok = False
                run.counters.api_errors += 1
                log.exception("dependency refresh failed")
                await self._db(_add_errors, self.sf, run.scan_id, iid,
                               [ErrorRec("api", f"dependency refresh failed: {exc}", phase="dependencies")])  # fmt: skip
                await self._db(_invalidate_checksums, self.sf, run.changed_ids)
            run.add_time("dependencies_s", perf_counter() - t_dep)

        code_refs: list[RawRef] = []
        if not run.cancel.is_set() and getattr(source, "analyze_code", False) and (run.successes or run.kind in CODE_KINDS):
            run.phase = "code analysis"
            await self._persist_activity(run, force=True)
            t_code = perf_counter()
            try:
                search = await self._db(
                    _code_search, self.sf, iid, source, sorted(names), run,
                    run.kind == "code_incremental", run.concurrency,
                )
                warns = search.warnings
                if not (search.cancelled or run.cancel.is_set() or run.stop.is_set()):
                    # one write transaction; say so first (the row cannot change until it commits)
                    self._set_activity(run, f"saving {len(search.refs)} code references")
                    await self._persist_activity(run, force=True)
                    run.counters.dependencies_discovered += await self._db(
                        _code_save, self.sf, iid, run.scan_id, search)
                    code_refs = search.refs
                    run.activity = None
                if warns:
                    await self._db(_add_errors, self.sf, run.scan_id, iid,
                                   [ErrorRec("extraction", w, phase="code analysis") for w in warns])  # fmt: skip
            except Exception as exc:  # noqa: BLE001 - optional step: never fail the scan for it
                log.exception("code analysis failed")
                dep_ok = dep_ok and run.kind not in CODE_KINDS  # the only purpose of a code scan: fail if it failed
                run.counters.api_errors += 1
                await self._db(_add_errors, self.sf, run.scan_id, iid,
                               [ErrorRec("extraction", f"code analysis failed: {exc}", phase="code analysis")])  # fmt: skip
            run.add_time("code_analysis_s", perf_counter() - t_code)

        if run.cancel.is_set():
            return "cancelled"
        if run.kind in CODE_KINDS and not dep_ok:
            return "failed"
        if run.failures and not run.successes:
            return "failed"
        if run.failures or not dep_ok:
            return "partial"
        if run.kind == "full":
            run.phase = "removal"
            t_rm = perf_counter()
            try:
                run.counters.assets_removed, unresolved = await self._db(
                    _mark_removed, self.sf, iid, run.seen, names, skipped,
                    scan_id=run.scan_id, refs=[*run.refs, *code_refs],
                )  # fmt: skip
                if unresolved is not None:
                    run.counters.unresolved_references = unresolved
            except Exception as exc:  # noqa: BLE001
                run.counters.api_errors += 1
                await self._db(_add_errors, self.sf, run.scan_id, iid,
                               [ErrorRec("api", f"removal pass failed: {exc}", phase="removal")])  # fmt: skip
                return "partial"
            finally:
                run.add_time("removal_s", perf_counter() - t_rm)
        return "succeeded"

    async def _scan_packages(self, run: _Run, source: InventorySource, packages: list[PackageInfo]) -> None:
        """Scan all packages with at most ``run.concurrency`` in flight; returns when ALL are finished.

        Cooperative cancel never cancels these tasks (a package whose transaction already committed must
        still report its changed ids so its dependencies get refreshed): each task notices ``run.cancel``
        itself. Only an outer cancellation (shutdown) cancels the tasks, and then nothing is left running.
        """
        sem = asyncio.Semaphore(run.concurrency)
        t_wall = perf_counter()
        tasks = [
            asyncio.create_task(self._scan_package(run, source, i, p, sem), name=f"scan-{run.scan_id}-pkg{i}")
            for i, p in enumerate(packages)
        ]
        try:
            results = await asyncio.gather(*tasks, return_exceptions=True)
        except BaseException:
            for t in tasks:
                t.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            raise
        run.add_time("read_parse_wall_s", perf_counter() - t_wall)
        for info, res in zip(packages, results, strict=True):
            if isinstance(res, asyncio.CancelledError) and run.cancel.is_set():
                continue
            if isinstance(res, BaseException):  # the package task itself broke (not a package failure)
                run.failures += 1
                run.counters.api_errors += 1
                log.error("scan %s: package %s task crashed: %r", run.scan_id, info.name, res)
                try:
                    await self._db(_add_errors, self.sf, run.scan_id, run.instance.id,
                                   [ErrorRec("api", f"{type(res).__name__}: {res}"[:2000],
                                             package_name=info.name, phase="package")])  # fmt: skip
                except Exception:  # noqa: BLE001
                    log.exception("could not record the crash of package %s", info.name)
        # Deterministic merge: listing order, whatever the completion order was.
        for idx in sorted(run.outcomes):
            out = run.outcomes[idx]
            run.seen |= out.seen
            run.changed_ids.extend(out.changed_ids)
            run.refs.extend(out.refs)
        stats = getattr(source, "stats", None)
        if callable(stats):
            st = stats()
            run.timing["files_opened"] = st.files_opened
            run.timing["bytes_read"] = st.bytes_read

    def _log_timing(self, run: _Run) -> None:
        t = run.timing
        if not t:
            return
        log.info(
            "scan %s (%s) timing: listing %.1fs, read+parse %.1fs summed over packages (%.1fs wall), "
            "persist %.1fs, dependencies %.1fs, code analysis %.1fs, removal %.1fs; "
            "%d files opened, %d bytes read; %d packages, concurrency %d",
            run.scan_id, run.kind, t.get("listing_s", 0), t.get("read_parse_s", 0),
            t.get("read_parse_wall_s", 0), t.get("persist_s", 0), t.get("dependencies_s", 0),
            t.get("code_analysis_s", 0), t.get("removal_s", 0), int(t.get("files_opened", 0)),
            int(t.get("bytes_read", 0)), run.packages_total, run.concurrency,
        )

    async def _scan_package(
        self, run: _Run, source: InventorySource, idx: int, info: PackageInfo, sem: asyncio.Semaphore
    ) -> None:
        iid = run.instance.id
        async with sem:
            if run.cancel.is_set():
                return
            run.current_package = info.name
            run.in_progress.add(info.name)
            try:
                known = await self._db(_load_known_checksums, self.sf, iid, info.name)
                guard = lambda call, label: self._guarded(run, call, label)  # noqa: E731
                t0 = perf_counter()
                fetched = await fetch_package(source, info.name, known, force=run.kind == "full", guard=guard)
                run.add_time("read_parse_s", perf_counter() - t0)
                if run.cancel.is_set():
                    return
                async with run.db_lock:  # the single writer: files were read without any transaction
                    if run.cancel.is_set():
                        return
                    t1 = perf_counter()
                    out = await self._db(
                        _persist_package, self.sf, iid, run.scan_id, info, fetched.assets, fetched.warnings,
                        source.evidence_source, force=run.kind == "full",
                        discovery_method=getattr(source, "discovery_method", "server_reported"),
                    )  # fmt: skip
                    run.add_time("persist_s", perf_counter() - t1)
                    # Committed: record at once (no await in between), merged in listing order later.
                    run.counters.add(out.counters)
                    run.counters.packages_scanned += 1
                    run.outcomes[idx] = out
                    run.successes += 1
            except asyncio.CancelledError:
                if run.cancel.is_set():
                    return  # cooperative cancel
                raise
            except Exception as exc:  # noqa: BLE001 - package failure is recorded, scan goes on
                if run.cancel.is_set() or run.stop.is_set() or isinstance(exc, ScanStopped):
                    return  # a reader thread stopped on cancel (the flag can be set a moment before run.cancel)
                run.failures += 1
                run.counters.api_errors += 1
                log.warning("scan %s: package %s failed: %s", run.scan_id, info.name, exc)
                async with run.db_lock:
                    await self._db(_add_errors, self.sf, run.scan_id, iid,
                                   [ErrorRec(_category(exc), f"{type(exc).__name__}: {exc}"[:2000],
                                             package_name=info.name, phase="package")])  # fmt: skip
            finally:
                run.in_progress.discard(info.name)
                run.packages_done += 1
                try:
                    await self._persist_state(run)
                except Exception:  # noqa: BLE001
                    log.exception("could not persist scan progress")


# ----------------------------------------------------------------- app wiring


def get_manager(app: FastAPI) -> ScanManager:
    mgr = getattr(app.state, "scan_manager", None)
    if mgr is None:
        default = default_source_factory(app)

        def factory(instance: IntegrationServerInstance):
            custom = getattr(app.state, "inventory_source_factory", None)
            return (custom or default)(instance)

        mgr = ScanManager(app.state.session_factory, factory)
        app.state.scan_manager = mgr
    return mgr


async def startup_recover(app: FastAPI) -> int:
    """Mark scans left ``queued``/``running`` by a previous process as ``interrupted``."""
    return await asyncio.to_thread(_recover_interrupted, app.state.session_factory)


async def shutdown(app: FastAPI) -> None:
    mgr = getattr(app.state, "scan_manager", None)
    if mgr is not None:
        await mgr.shutdown()
