"""The "Changes" view: which packages / entities a commit or a commit range of the scanned folder modified.

Git is read with :mod:`app.gitview.repo` (dulwich, read-only, no git executable); paths are mapped to IS
packages and entities with :mod:`app.gitview.mapping`. Types and dependencies come from the **last scan**
(not from the selected commits). Edges are only drawn between changed entities that the last scan knows
(alive assets); package edges are the aggregate of those entity edges across packages.

Range semantics: ``to`` alone = that commit against its first parent (a merge shows what it brought in);
``from`` + ``to`` = the selected commits ``older..newer`` with both ends included (base = first parent of
the older one), the two ends may come in any order and must both be on the current branch.
"""
from __future__ import annotations

import os
from collections import defaultdict
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database.models import Dependency, IntegrationServerInstance, Scan
from app.gitview import mapping as m
from app.gitview import repo as gv
from app.security import is_network_path

MAX_ENTITIES = 2000  # changed entities returned (sorted by package, qualified name); more -> truncated
MAX_ENTITY_EDGES = 10_000  # entity edges returned; more -> truncated
MAX_PATHS = 20  # changed paths listed per entity / package (counts are always complete)
MAX_OUTSIDE_SAMPLE = 50  # paths listed of the changes outside every package
CHUNK = 500  # ids per IN (...)


class NotFolderInstance(gv.GitViewError):
    """The instance does not read a local folder, so there is no git repository to look at."""

    code = "not_folder_instance"


def folder_of(inst: IntegrationServerInstance) -> str | None:
    cfg = inst.scan_config or {}
    if cfg.get("source") != "folder":
        return None
    folder = os.path.expanduser(str(cfg.get("folder_path") or "").strip())  # as the scan does
    return None if not folder or is_network_path(folder) else folder


def _open(inst: IntegrationServerInstance) -> tuple[gv.GitRepository, str]:
    folder = folder_of(inst)
    if folder is None:
        raise NotFolderInstance("This instance does not read a local folder; there is no git repository.")
    return gv.open_repository(folder), folder


def _warn(w: gv.GitWarning) -> dict[str, str]:
    return {"code": w.code, "message": w.message}


def last_scan(s: Session, instance_id: str, kinds: tuple[str, ...] | None = None) -> dict[str, Any] | None:
    """The newest finished scan whose data is in the database (succeeded/partial), optionally of ``kinds``."""
    query = select(Scan.id, Scan.kind, Scan.status, Scan.ended_at).where(
        Scan.instance_id == instance_id, Scan.status.in_(("succeeded", "partial")),
        Scan.ended_at.is_not(None))
    if kinds:
        query = query.where(Scan.kind.in_(kinds))
    row = s.execute(query.order_by(Scan.ended_at.desc()).limit(1)).first()
    if row is None:
        return None
    ended = row.ended_at if row.ended_at.tzinfo else row.ended_at.replace(tzinfo=UTC)
    return {"id": row.id, "kind": row.kind, "status": row.status, "ended_at": ended}


def _scan_warnings(
    s: Session, instance_id: str, gr: gv.GitRepository, head: str | None, scan: dict[str, Any] | None
) -> list[dict[str, str]]:
    if scan is None:
        return [{"code": "no_scan", "message": "The folder has not been scanned yet: entities are shown "
                 "without types and no dependencies are known."}]
    t = gr.commit_time(head) if head else None
    if t is None:
        return []
    # Single-package and code-only scans leave other packages as they were, so they do not count here.
    whole = last_scan(s, instance_id, ("full", "incremental"))
    if whole is None or datetime.fromtimestamp(t, UTC) > whole["ended_at"]:
        return [{"code": "scan_may_be_stale", "message": "No full or incremental scan has finished since the "
                 "newest commit: dependencies may be out of date. Run one to refresh them."}]
    return []


# ------------------------------------------------------------------------------------------------ status


def status(s: Session, inst: IntegrationServerInstance) -> dict[str, Any]:
    """Never raises for repository problems: ``is_repo=False`` with an ``error`` code instead."""
    scan = last_scan(s, inst.id)
    base: dict[str, Any] = {"is_repo": False, "prefix": "", "head": None, "branch": None, "detached": False,
                            "shallow": False, "partial": False, "single_package": None, "last_scan": scan,
                            "error": None, "message": None, "warnings": []}
    try:
        gr, folder = _open(inst)
    except gv.GitViewError as exc:
        msg = str(exc)
        return {**base, "error": exc.code, "message": msg, "warnings": [{"code": exc.code, "message": msg}]}
    with gr:
        st = gr.status()
        warnings = [_warn(w) for w in st.warnings] + _scan_warnings(s, inst.id, gr, st.head, scan)
    return {**base, "is_repo": True, "prefix": st.prefix, "head": st.head, "branch": st.branch,
            "detached": st.detached, "shallow": st.shallow, "partial": st.partial,
            "single_package": m.single_package_name(folder), "warnings": warnings}


# ------------------------------------------------------------------------------------------------ commits


def commits(inst: IntegrationServerInstance, *, limit: int, offset: int, after: str | None, text: str | None,
            author: str | None, since: datetime | None, until: datetime | None) -> dict[str, Any]:
    gr, _ = _open(inst)
    with gr:
        page = gr.commits(limit, offset, after=after, text=text, author=author, since=since, until=until)
    return {
        "items": [{
            "sha": c.sha, "short": c.short, "subject": c.subject, "body_first_line": c.body_first_line,
            "author": c.author, "date": c.date, "parents": list(c.parents), "is_merge": len(c.parents) > 1,
            "touches_folder": c.touches_folder, "shallow": c.shallow,
        } for c in page.items],
        "total": page.total, "offset": page.offset, "limit": limit, "has_more": page.has_more,
        "truncated": page.truncated, "warnings": [_warn(w) for w in page.warnings],
    }


# ------------------------------------------------------------------------------------------------ changes


def entity_id(package: str, qualified_name: str) -> str:
    return f"ent:{package}/{qualified_name}"


def _short_name(qn: str) -> str:
    return qn.rsplit(":", 1)[-1] if ":" in qn else qn.rsplit(".", 1)[-1]


def _edges(s: Session, instance_id: str, kept: list[m.EntityChange]) -> tuple[list[dict], bool]:
    """Dependency rows of the last scan between two kept, alive changed entities, one edge per entity pair."""
    owner: dict[str, str] = {}
    for e in kept:
        if e.in_scan:
            for a in e.asset_ids:
                owner[a] = entity_id(e.package, e.qualified_name)
    ids = sorted(owner)
    pairs: dict[tuple[str, str], dict[str, int]] = defaultdict(lambda: defaultdict(int))
    for i in range(0, len(ids), CHUNK):
        rows = s.execute(
            select(Dependency.source_asset_id, Dependency.target_asset_id, Dependency.relationship_type)
            .where(Dependency.instance_id == instance_id, Dependency.source_asset_id.in_(ids[i:i + CHUNK]),
                   Dependency.target_asset_id.is_not(None))
        )
        for src, tgt, rel in rows:
            a, b = owner.get(src), owner.get(tgt)
            if a is None or b is None or a == b:
                continue
            pairs[(a, b)][rel] += 1
    edges = [{"id": f"{a}->{b}", "source": a, "target": b, "relationship_types": sorted(rels),
              "count": sum(rels.values())} for (a, b), rels in sorted(pairs.items())]
    truncated = len(edges) > MAX_ENTITY_EDGES
    return edges[:MAX_ENTITY_EDGES], truncated


def _package_edges(edges: list[dict], pkg_of: dict[str, str]) -> list[dict]:
    agg: dict[tuple[str, str], tuple[int, set[str]]] = {}
    for e in edges:
        a, b = pkg_of[e["source"]], pkg_of[e["target"]]
        if a == b:
            continue  # same-package dependencies are only shown at entity level
        n, rels = agg.get((a, b), (0, set()))
        agg[(a, b)] = (n + 1, rels | set(e["relationship_types"]))
    return [{"id": f"pkg:{a}->pkg:{b}", "source": f"pkg:{a}", "target": f"pkg:{b}", "count": n,
             "relationship_types": sorted(rels)} for (a, b), (n, rels) in sorted(agg.items())]


def changes(s: Session, inst: IntegrationServerInstance, from_rev: str | None, to_rev: str) -> dict[str, Any]:
    scan = last_scan(s, inst.id)
    gr, folder = _open(inst)
    with gr:
        warnings: list[dict[str, str]] = []
        if from_rev is None:
            to = gr.resolve(to_rev)
            older, ancestor = to, True
            cs = gr.changed_paths(None, to)
        else:
            older, to, ancestor = gr.order_range(from_rev, to_rev)
            cs = gr.changed_range(older, to)
            if not ancestor:
                warnings.append({"code": "range_not_linear", "message": "The two selected commits are on "
                                 "different lines of a merge: the result is the plain difference between the "
                                 "older commit's parent and the newer commit."})
        single = m.single_package_name(folder)
        shas = [c for c in (cs.to_sha, cs.from_sha) if c]

        def is_asset_file(path: str) -> bool:
            return any(gr.has_file(c, path) for c in shas)

        def is_package(name: str) -> bool:
            return any(gr.has_file(c, f"{name}/{m.MANIFEST}") for c in shas)

        mapped = m.map_changes(cs, single)
        mc = m.resolve(mapped, m.load_scan_index(s, inst.id, mapped), single,
                       is_asset_file=is_asset_file, is_package=is_package)
        head = gr.status().head
        warnings = [_warn(w) for w in mc.warnings] + warnings + _scan_warnings(s, inst.id, gr, head, scan)

    all_entities = list(mc.entities)  # sorted by (package, qualified name)
    kept = all_entities[:MAX_ENTITIES]
    truncated = mc.truncated
    if len(all_entities) > MAX_ENTITIES:
        truncated = True
        warnings.append({"code": "too_many_entities",
                         "message": f"{len(all_entities)} entities changed; only the first {MAX_ENTITIES} "
                         "(by package and name) are shown."})
    edges, edges_cut = _edges(s, inst.id, kept)
    if edges_cut:
        truncated = True
        warnings.append({"code": "too_many_edges",
                         "message": f"Only the first {MAX_ENTITY_EDGES} dependencies are shown."})

    pkg_of = {entity_id(e.package, e.qualified_name): e.package for e in kept}
    by_pkg: dict[str, list[str]] = defaultdict(list)
    for e in kept:
        by_pkg[e.package].append(entity_id(e.package, e.qualified_name))
    entities_out = []
    ghosts = []
    for e in kept:
        eid = entity_id(e.package, e.qualified_name)
        ghost = not e.in_scan or e.state == m.DELETED
        if ghost:
            ghosts.append(eid)
        entities_out.append({
            "id": eid, "asset_id": e.asset_ids[0] if e.in_scan and e.asset_ids else None,
            "asset_ids": list(e.asset_ids), "package": e.package, "qualified_name": e.qualified_name,
            "name": _short_name(e.qualified_name), "type": e.asset_type, "state": e.state,
            "renamed_from": ({"package": e.renamed_from[0], "qualified_name": e.renamed_from[1]}
                             if e.renamed_from else None),
            "in_scan": e.in_scan, "removed_in_scan": e.removed_in_scan, "ghost": ghost,
            "from_java": e.from_java, "file_count": len(e.paths), "paths": list(e.paths[:MAX_PATHS]),
        })
    packages_out = [{
        "id": f"pkg:{p.name}", "name": p.name, "changed": True, "state": p.state,
        "package_level_change": bool(p.paths) or p.state != m.MODIFIED,
        "change_count": p.entity_count + len(p.paths) + len(p.renamed_away), "entity_count": p.entity_count,
        "package_level_files": len(p.paths), "paths": list(p.paths[:MAX_PATHS]),
        "renamed_away": list(p.renamed_away), "in_scan": p.in_scan, "removed_in_scan": p.removed_in_scan,
        "entities": by_pkg.get(p.name, []),
    } for p in mc.packages]
    return {
        "range": {"kind": "commit" if older == to else "range", "from_sha": None if older == to else older,
                  "to_sha": to, "base_sha": cs.from_sha, "linear": ancestor},
        "complete": mc.complete, "truncated": truncated,
        "packages": packages_out, "entities": entities_out,
        "entity_edges": edges, "package_edges": _package_edges(edges, pkg_of),
        "ghosts": ghosts,
        "outside": {"count": len(mc.outside), "sample": list(mc.outside[:MAX_OUTSIDE_SAMPLE])},
        "ignored_count": len(mc.ignored),
        "totals": {"packages": len(mc.packages), "entities": len(all_entities),
                   "entities_returned": len(kept), "files": len(cs.changes)},
        "last_scan": scan, "warnings": warnings,
        "limits": {"max_entities": MAX_ENTITIES, "max_entity_edges": MAX_ENTITY_EDGES, "max_paths": MAX_PATHS,
                   "max_outside_sample": MAX_OUTSIDE_SAMPLE, "max_changed_files": gv.MAX_CHANGES},
    }
