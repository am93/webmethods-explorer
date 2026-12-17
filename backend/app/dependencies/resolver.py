"""Turn raw server-reported reference/dependent entries into Dependency rows.

Direction is always CONSUMER -> DEPENDENCY. A ``references`` entry reported by
asset X naming Y means X -> Y. A ``dependents`` entry reported by asset X naming
Y means Y -> X (inverted). Duplicates collapse on
(source, target-or-ref, relationship_type).

An empty reference list is NOT evidence of "no dependencies": use
:func:`coverage_by_package` to see how much of the inventory was fully reported.
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from typing import Any, Literal

from sqlalchemy import case, delete, func, select
from sqlalchemy.orm import Session

from app.database.models import Asset, Dependency

CONFIDENCE_RANK = {"server_reported": 0, "static": 1, "inferred": 2, "unresolved": 3}


@dataclass(frozen=True)
class RawRef:
    """One reference/dependent entry as reported for ``owner``."""

    owner_qualified_name: str
    owner_package: str
    other_qualified_name: str
    kind: Literal["references", "dependents"] = "references"
    owner_type: str | None = None
    other_type: str | None = None
    other_package: str | None = None
    relationship_type: str = "references"
    discovery_method: str = "server_reported"
    evidence_source: str = "pub.assets:getPackageAssets"
    confidence: str | None = None  # defaults to discovery_method
    evidence: dict[str, Any] | None = None


@dataclass
class ResolvedDependency:
    instance_id: str
    source_asset_id: str
    target_asset_id: str | None
    source_package: str
    target_package: str | None
    target_ref: str | None
    relationship_type: str
    discovery_method: str
    evidence_source: str
    confidence: str
    resolution_status: str
    evidence: dict[str, Any] | None = None

    @property
    def key(self) -> tuple[str, str, str, str]:
        return (
            self.source_asset_id,
            self.target_asset_id or "",
            self.target_ref if self.target_asset_id is None else "",
            self.relationship_type,
        )

    def to_model(self, scan_id: str | None = None) -> Dependency:
        return Dependency(scan_id=scan_id, **self.__dict__)


@dataclass
class ResolutionResult:
    dependencies: list[ResolvedDependency] = field(default_factory=list)
    skipped: list[RawRef] = field(default_factory=list)  # owner/source asset unknown

    @property
    def unresolved_count(self) -> int:
        return sum(1 for d in self.dependencies if d.target_asset_id is None)


class _AssetIndex:
    def __init__(self, session: Session, instance_id: str):
        self.by_name: dict[str, list[tuple[str, str, str]]] = defaultdict(list)
        rows = session.execute(
            select(Asset.id, Asset.qualified_name, Asset.package_name, Asset.asset_type).where(
                Asset.instance_id == instance_id, Asset.removed_at.is_(None)
            )
        )
        for aid, qn, pkg, typ in rows:
            self.by_name[qn].append((aid, pkg, typ))

    def lookup(
        self, qn: str, typ: str | None, pkg: str | None, prefer_pkg: str | None
    ) -> tuple[tuple[str, str, str] | None, list[str]]:
        """Return (match, candidate ids). match is None if absent or ambiguous."""
        cands = self.by_name.get(qn, [])
        if typ:
            cands = [c for c in cands if c[2] == typ]
        if pkg:
            cands = [c for c in cands if c[1] == pkg]
        if len(cands) > 1 and prefer_pkg:
            same = [c for c in cands if c[1] == prefer_pkg]
            if len(same) == 1:
                cands = same
        if len(cands) == 1:
            return cands[0], []
        return None, [c[0] for c in cands]


def resolve_references(
    session: Session, instance_id: str, refs: list[RawRef]
) -> ResolutionResult:
    index = _AssetIndex(session, instance_id)
    result = ResolutionResult()
    merged: dict[tuple, ResolvedDependency] = {}

    for ref in refs:
        owner, _ = index.lookup(
            ref.owner_qualified_name, ref.owner_type, ref.owner_package, None
        )
        if owner is None:
            result.skipped.append(ref)
            continue
        method = ref.discovery_method
        conf = ref.confidence or method
        other, candidates = index.lookup(
            ref.other_qualified_name, ref.other_type, ref.other_package, ref.owner_package
        )
        evidence = dict(ref.evidence or {})
        if ref.kind == "references":
            src, tgt = owner, other
        else:
            # Inverted: the named asset consumes the owner. If the consumer is
            # unknown we cannot create a row (source must exist).
            if other is None:
                result.skipped.append(ref)
                continue
            src, tgt = other, owner
        if tgt is None:
            if candidates:
                evidence["ambiguous_candidates"] = candidates
            dep = ResolvedDependency(
                instance_id, src[0], None, src[1], ref.other_package,
                ref.other_qualified_name, ref.relationship_type, method,
                ref.evidence_source, "unresolved", "unresolved", evidence or None,
            )
        else:
            dep = ResolvedDependency(
                instance_id, src[0], tgt[0], src[1], tgt[1], None,
                ref.relationship_type, method, ref.evidence_source, conf, "resolved",
                evidence or None,
            )
        prev = merged.get(dep.key)
        if prev is None:
            merged[dep.key] = dep
            continue
        # Duplicate: keep the strongest evidence, remember the others.
        keep, drop = (
            (dep, prev)
            if CONFIDENCE_RANK.get(dep.confidence, 9) < CONFIDENCE_RANK.get(prev.confidence, 9)
            else (prev, dep)
        )
        ev = dict(keep.evidence or {})
        ev.setdefault("also_seen_via", [])
        ev["also_seen_via"].append(
            {"discovery_method": drop.discovery_method, "evidence_source": drop.evidence_source}
        )
        keep.evidence = ev
        merged[dep.key] = keep

    result.dependencies = list(merged.values())
    return result


def store_dependencies(
    session: Session,
    instance_id: str,
    deps: list[ResolvedDependency],
    *,
    replace_source_packages: list[str] | None = None,
    scan_id: str | None = None,
) -> int:
    """Persist resolved dependencies. Optionally replace rows whose source package
    is in ``replace_source_packages``; otherwise existing identical keys are skipped.
    Returns the number of rows inserted. Caller commits."""
    existing: set[tuple] = set()
    if replace_source_packages is not None:
        session.execute(
            delete(Dependency).where(
                Dependency.instance_id == instance_id,
                Dependency.source_package.in_(replace_source_packages),
            )
        )
    else:
        for d in session.execute(
            select(Dependency).where(Dependency.instance_id == instance_id)
        ).scalars():
            existing.add(
                (d.source_asset_id, d.target_asset_id or "",
                 d.target_ref if d.target_asset_id is None else "", d.relationship_type)
            )
    n = 0
    for dep in deps:
        if dep.key in existing:
            continue
        session.add(dep.to_model(scan_id))
        n += 1
    session.flush()
    return n


def coverage_by_package(
    session: Session, instance_id: str, packages: list[str] | None = None
) -> dict[str, dict[str, float | int]]:
    """Per-package dependency coverage: assets without references/dependents errors
    divided by assets. Packages with no assets report ratio 1.0 with total 0."""
    has_err = case(
        (Asset.references_error.is_not(None) | Asset.dependents_error.is_not(None), 1),
        else_=0,
    )
    stmt = (
        select(Asset.package_name, func.count(), func.sum(has_err))
        .where(Asset.instance_id == instance_id, Asset.removed_at.is_(None))
        .group_by(Asset.package_name)
    )
    if packages is not None:
        stmt = stmt.where(Asset.package_name.in_(packages))
    out: dict[str, dict[str, float | int]] = {}
    for pkg, total, errs in session.execute(stmt):
        errs = int(errs or 0)
        out[pkg] = {
            "assets_total": total,
            "assets_with_dependency_errors": errs,
            "ratio": (total - errs) / total if total else 1.0,
        }
    return out
