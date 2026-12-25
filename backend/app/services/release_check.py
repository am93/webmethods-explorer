"""Release check: the per-instance pool of reference tickets.

The pool is the set of tickets that are currently in a release. It is stored server-side (table
``ticket_pool``), one pool per instance, at most ``MAX_POOL`` tickets. Tickets are normalised to upper
case and must look like ``XYZ-1234``.
"""
from __future__ import annotations

import re
from collections.abc import Iterable

from sqlalchemy import delete, func, or_, select
from sqlalchemy.orm import Session

from app.database import repository as repo
from app.database.models import Asset, AssetTicket, Dependency, TicketPoolEntry, utcnow

MAX_POOL = 200
CHUNK = 500  # ids per IN (...)
TICKET_RE = re.compile(r"[A-Za-z][A-Za-z0-9]*-[0-9]{1,12}", re.ASCII)


class PoolError(ValueError):
    """Invalid pool input; the message is shown to the user (HTTP 422)."""


def normalize_valid(raw: str) -> str | None:
    """Canonical ticket, or None when the text is not a valid ticket."""
    t = repo.normalize_ticket(raw)
    return t if TICKET_RE.fullmatch(t) and len(t) <= 64 else None


def validate_tickets(raw: Iterable[str]) -> list[str]:
    """Normalised, de-duplicated tickets (input order). Names the first invalid entry."""
    seen: dict[str, None] = {}
    for item in raw:
        t = normalize_valid(item)
        if t is None:
            shown = item.strip()[:40] or "(empty)"
            raise PoolError(
                f"Invalid ticket {shown!r}: expected letters, a dash and digits, e.g. XYZ-1234"
            )
        seen.setdefault(t)
    return list(seen)


def get_pool(s: Session, instance_id: str) -> list[str]:
    """The pool's tickets, sorted."""
    return list(s.scalars(
        select(TicketPoolEntry.ticket).where(TicketPoolEntry.instance_id == instance_id)
        .order_by(TicketPoolEntry.ticket)
    ))


def pool_tickets_with_counts(s: Session, instance_id: str) -> list[dict]:
    """``[{ticket, asset_count, package_count}]`` sorted by ticket; counts cover non-removed assets only."""
    tickets = get_pool(s, instance_id)
    counts: dict[str, tuple[int, int]] = {}
    for i in range(0, len(tickets), CHUNK):
        rows = s.execute(
            select(AssetTicket.ticket, func.count(Asset.id), func.count(func.distinct(Asset.package_name)))
            .join(Asset, Asset.id == AssetTicket.asset_id)
            .where(AssetTicket.instance_id == instance_id, Asset.removed_at.is_(None),
                   AssetTicket.ticket.in_(tickets[i:i + CHUNK]))
            .group_by(AssetTicket.ticket)
        )
        counts.update({t: (a, p) for t, a, p in rows})
    return [{"ticket": t, "asset_count": counts.get(t, (0, 0))[0], "package_count": counts.get(t, (0, 0))[1]}
            for t in tickets]


def _check_cap(n: int) -> None:
    if n > MAX_POOL:
        raise PoolError(f"The pool holds at most {MAX_POOL} tickets (got {n})")


def replace_pool(s: Session, instance_id: str, raw: Iterable[str]) -> list[str]:
    tickets = validate_tickets(raw)
    _check_cap(len(tickets))
    s.execute(delete(TicketPoolEntry).where(TicketPoolEntry.instance_id == instance_id))
    now = utcnow()
    s.add_all(TicketPoolEntry(instance_id=instance_id, ticket=t, added_at=now) for t in tickets)
    s.commit()
    return sorted(tickets)


def add_to_pool(s: Session, instance_id: str, raw: Iterable[str]) -> list[str]:
    new = validate_tickets(raw)
    have = set(get_pool(s, instance_id))
    added = [t for t in new if t not in have]
    _check_cap(len(have) + len(added))
    now = utcnow()
    s.add_all(TicketPoolEntry(instance_id=instance_id, ticket=t, added_at=now) for t in added)
    s.commit()
    return get_pool(s, instance_id)


def remove_from_pool(s: Session, instance_id: str, raw: str) -> None:
    """Idempotent: an absent or malformed ticket is simply not there."""
    t = repo.normalize_ticket(raw)
    s.execute(delete(TicketPoolEntry).where(
        TicketPoolEntry.instance_id == instance_id, TicketPoolEntry.ticket == t))
    s.commit()


# --------------------------------------------------------------------------------------------------
# The check: which packages/entities of the pool does a new ticket touch?
# --------------------------------------------------------------------------------------------------

MAX_FINDINGS = 5000  # findings listed; summary and graph always cover everything

KIND_SEVERITY = {
    "shared_entity": 1,
    "depends_on_pool_entity": 2,
    "used_by_pool_entity": 2,
    "depends_on_pool_package": 3,
    "used_by_pool_package": 3,
    "shared_package": 4,
}
KINDS = list(KIND_SEVERITY)  # also the tie-break order (depends_on before used_by)
_RANK = {k: i for i, k in enumerate(KINDS)}

W_POOL_EMPTY = "the pool is empty"
W_IN_POOL = "new ticket is part of the pool"


def _chunks(ids: list[str]) -> Iterable[list[str]]:
    for i in range(0, len(ids), CHUNK):
        yield ids[i:i + CHUNK]


def _alive_assets(s: Session, instance_id: str, ids: Iterable[str]) -> dict[str, tuple[str, str, str]]:
    """id -> (qualified_name, asset_type, package_name) of the non-removed assets among ``ids``."""
    out: dict[str, tuple[str, str, str]] = {}
    for part in _chunks(sorted(set(ids))):
        for i, q, t, p in s.execute(
            select(Asset.id, Asset.qualified_name, Asset.asset_type, Asset.package_name)
            .where(Asset.instance_id == instance_id, Asset.removed_at.is_(None), Asset.id.in_(part))
        ):
            out[i] = (q, t, p)
    return out


def _tickets_of(s: Session, ids: Iterable[str]) -> dict[str, list[str]]:
    out: dict[str, list[str]] = {}
    for part in _chunks(sorted(set(ids))):
        for a, t in s.execute(select(AssetTicket.asset_id, AssetTicket.ticket)
                              .where(AssetTicket.asset_id.in_(part))):
            out.setdefault(a, []).append(t)
    return {a: sorted(ts) for a, ts in out.items()}


def _incomplete_ids(s: Session, ids: Iterable[str]) -> set[str]:
    """Those of ``ids`` whose calls may be missing: extraction not ok, or references not (fully) read."""
    out: set[str] = set()
    for part in _chunks(sorted(ids)):
        out.update(s.scalars(select(Asset.id).where(
            Asset.id.in_(part), or_(Asset.extraction_status != "ok", Asset.references_error.is_not(None)))))
    return out


def _unresolved_refs_to(s: Session, instance_id: str, new: dict[str, tuple[str, str, str]]) -> int:
    """Unresolved (also ambiguous) references of other assets that name an entity of the new ticket.
    Matched by name only: a stored target package may be out of date. The new ticket's own count apart."""
    n = 0
    for part in _chunks(sorted({q for q, _, _ in new.values()})):
        n += sum(src not in new for src in s.scalars(
            select(Dependency.source_asset_id)
            .join(Asset, Asset.id == Dependency.source_asset_id)
            .where(Dependency.instance_id == instance_id, Dependency.target_asset_id.is_(None),
                   Dependency.target_ref.in_(part), Asset.removed_at.is_(None))))
    return n


def release_check(s: Session, instance_id: str, ticket: str) -> dict:
    """Compare a (validated, normalised) new ticket with the instance's pool. See docs/API_CONTRACT.md."""
    warnings: list[str] = []
    pool = get_pool(s, instance_id)
    if ticket in pool:
        warnings.append(W_IN_POOL)
        pool = [t for t in pool if t != ticket]
    if not pool:
        warnings.append(W_POOL_EMPTY)

    # N: the new ticket's entities
    new: dict[str, tuple[str, str, str]] = {
        i: (q, t, p) for i, q, t, p in s.execute(
            select(Asset.id, Asset.qualified_name, Asset.asset_type, Asset.package_name).where(
                Asset.instance_id == instance_id, Asset.removed_at.is_(None),
                Asset.id.in_(repo.ticket_asset_ids_query(instance_id, ticket))))
    }
    if not new:
        warnings.append(f"no assets carry {ticket}")

    # P: entities carrying a pool ticket (id -> pool tickets); pool packages (package -> pool tickets)
    pool_ent: dict[str, set[str]] = {}
    info: dict[str, tuple[str, str, str]] = dict(new)
    pool_pkg: dict[str, set[str]] = {}
    for part in _chunks(pool):
        for i, t, q, typ, p in s.execute(
            select(AssetTicket.asset_id, AssetTicket.ticket, Asset.qualified_name, Asset.asset_type,
                   Asset.package_name)
            .join(Asset, Asset.id == AssetTicket.asset_id)
            .where(AssetTicket.instance_id == instance_id, Asset.instance_id == instance_id,
                   Asset.removed_at.is_(None), AssetTicket.ticket.in_(part))
        ):
            pool_ent.setdefault(i, set()).add(t)
            pool_pkg.setdefault(p, set()).add(t)
            info[i] = (q, typ, p)

    # Dependency rows touching N, both directions. Resolved = target_asset_id set.
    rows: list[tuple[str, str, str]] = []  # (source, target, relationship_type)
    unresolved = 0
    new_ids = sorted(new)
    if pool:
        for part in _chunks(new_ids):
            for src, tgt, rel in s.execute(
                select(Dependency.source_asset_id, Dependency.target_asset_id, Dependency.relationship_type)
                .where(Dependency.instance_id == instance_id, Dependency.source_asset_id.in_(part))
            ):
                if tgt is None:
                    unresolved += 1
                else:
                    rows.append((src, tgt, rel))
            rows.extend(s.execute(
                select(Dependency.source_asset_id, Dependency.target_asset_id, Dependency.relationship_type)
                .where(Dependency.instance_id == instance_id, Dependency.target_asset_id.in_(part),
                       Dependency.source_asset_id.not_in(part))  # those came with the query above
            ).tuples())
    else:
        for part in _chunks(new_ids):
            unresolved += s.scalar(
                select(func.count()).select_from(Dependency)
                .where(Dependency.instance_id == instance_id, Dependency.source_asset_id.in_(part),
                       Dependency.target_asset_id.is_(None))) or 0
    if unresolved:
        warnings.append(f"{unresolved} unresolved references of the new ticket were not checked")
    incoming = _unresolved_refs_to(s, instance_id, new)
    if incoming:
        warnings.append(
            f"{incoming} unresolved or ambiguous references to the new ticket's entities were not checked")
    incomplete = _incomplete_ids(s, new.keys() | pool_ent.keys())
    if incomplete:
        n_new = len(incomplete & new.keys())
        warnings.append(f"not fully analysed, so calls may be missing: {n_new} entities of the new ticket, "
                        f"{len(incomplete) - n_new} of the pool")

    # Other ends: every one is loaded (alive only); the classification below decides which matter.
    others = {x for src, tgt, _ in rows for x in (src, tgt) if x not in info}
    info.update(_alive_assets(s, instance_id, others))
    # An unreadable entity has no tickets (e.g. it moved and its node.ndf is broken): it may be a pool entity.
    unreadable = sum(s.scalar(select(func.count()).select_from(Asset).where(
        Asset.id.in_(part), Asset.instance_id == instance_id, Asset.removed_at.is_(None),
        Asset.extraction_status == "error")) for part in _chunks(sorted(others)))
    if unreadable:
        warnings.append(
            f"{unreadable} entities linked to the new ticket could not be read, so their tickets are unknown")

    # Classify each resolved row; one finding per unordered entity pair, strongest kind wins.
    best: dict[frozenset[str], tuple[int, str, str, str, str]] = {}  # pair -> (rank, kind, new, other, rel)

    def offer(kind: str, n: str, o: str, rel: str) -> None:
        key = frozenset((n, o))
        cand = (_RANK[kind], kind, n, o, rel)
        cur = best.get(key)
        if cur is None or cand < cur:
            best[key] = cand

    for src, tgt, rel in rows:
        if src == tgt or src not in info or tgt not in info:
            continue  # self-reference, or an end that is removed / in another instance
        s_new, t_new = src in new, tgt in new
        if s_new and t_new:
            if tgt in pool_ent:
                offer("depends_on_pool_entity", src, tgt, rel)
            elif src in pool_ent:
                offer("used_by_pool_entity", tgt, src, rel)
            # else: internal to the new ticket
        elif s_new:
            if tgt in pool_ent:
                offer("depends_on_pool_entity", src, tgt, rel)
            elif info[tgt][2] in pool_pkg:
                offer("depends_on_pool_package", src, tgt, rel)
        elif t_new:
            if src in pool_ent:
                offer("used_by_pool_entity", tgt, src, rel)
            elif info[src][2] in pool_pkg:
                offer("used_by_pool_package", tgt, src, rel)

    raw: list[tuple[str, str, str | None, str | None]] = [  # (kind, new, other, rel)
        (k, n, o, r) for _, k, n, o, r in best.values()]
    if pool:
        with_dep = {n for _, n, _, _ in raw}
        for n in new_ids:
            if n in pool_ent:
                raw.append(("shared_entity", n, None, None))
            elif n not in with_dep and info[n][2] in pool_pkg:
                raw.append(("shared_package", n, None, None))

    def pkg_of(i: str | None) -> str | None:
        return info[i][2] if i else None

    # Summary, graph (from all findings)
    summary: dict[str, int] = dict.fromkeys(KINDS, 0)
    new_count: dict[str, int] = {}
    for n in new_ids:
        new_count[info[n][2]] = new_count.get(info[n][2], 0) + 1
    finding_count: dict[str, int] = {}
    edges: dict[tuple[str, str, str], int] = {}
    for kind, n, o, _ in raw:
        summary[kind] += 1
        np_, op = pkg_of(n), pkg_of(o)
        for p in {np_, op} - {None}:
            finding_count[p] = finding_count.get(p, 0) + 1
        if o is not None and np_ != op:  # same-package dependencies draw no self-loop
            a, b = (np_, op) if kind.startswith("depends_on") else (op, np_)
            edges[(a, b, kind)] = edges.get((a, b, kind), 0) + 1

    nodes = []
    # Non-pool packages only get findings from dependency findings (shared_* are in pool packages).
    pkgs = sorted(set(pool_pkg) | set(finding_count))
    for p in pkgs:
        is_pool = p in pool_pkg
        nodes.append({
            "id": f"pkg:{p}", "package": p, "role": "pool" if is_pool else "new",
            "state": ("match" if finding_count.get(p) else "dimmed") if is_pool else "new",
            "pool_tickets": sorted(pool_pkg.get(p, ())),
            "new_entity_count": new_count.get(p, 0), "finding_count": finding_count.get(p, 0),
        })
    summary["total"] = len(raw)
    summary["conflicting_pool_packages"] = sum(1 for nd in nodes if nd["state"] == "match")
    summary["new_ticket_entities"] = len(new)
    summary["new_ticket_packages"] = len(new_count)

    # Findings: sort, cap, then materialise only the listed ones
    def sort_key(f: tuple) -> tuple:
        kind, n, o, _ = f
        return (KIND_SEVERITY[kind], info[n][2], info[n][0], info[o][0] if o else "", _RANK[kind], n, o or "")

    raw.sort(key=sort_key)
    truncated = len(raw) > MAX_FINDINGS
    listed = raw[:MAX_FINDINGS]
    tickets = _tickets_of(s, {x for _, n, o, _ in listed for x in (n, o) if x})
    findings = []
    for kind, n, o, rel in listed:
        q, typ, p = info[n]
        if kind == "shared_entity":
            pt = pool_ent[n]
        elif kind in ("depends_on_pool_entity", "used_by_pool_entity"):
            pt = pool_ent[o]
        elif kind == "shared_package":
            pt = pool_pkg[p]
        else:
            pt = pool_pkg[info[o][2]]
        findings.append({
            "kind": kind, "severity": KIND_SEVERITY[kind], "package": p,
            "entity": {"id": n, "qualified_name": q, "type": typ, "package": p,
                       "tickets": tickets.get(n, [])},
            "other": None if o is None else {
                "id": o, "qualified_name": info[o][0], "package": info[o][2], "tickets": tickets.get(o, [])},
            "pool_tickets": sorted(pt),
            "relationship_type": rel,
            "direction": None if o is None else ("uses" if kind.startswith("depends_on") else "used_by"),
        })

    return {
        "ticket": ticket, "pool": pool, "summary": summary, "findings": findings,
        "graph": {"nodes": nodes,
                  "edges": [{"source": f"pkg:{a}", "target": f"pkg:{b}", "kind": k, "count": c}
                            for (a, b, k), c in sorted(edges.items())]},
        "warnings": warnings, "truncated": truncated,
    }
