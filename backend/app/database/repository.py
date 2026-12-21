"""Read/write queries for the inventory API. All queries are instance-scoped and
exclude soft-removed rows (``removed_at``) unless asked otherwise."""
from __future__ import annotations

import re
from dataclasses import dataclass

from sqlalchemy import func, or_, select, text
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.database.models import Asset, AssetTicket, IntegrationServerInstance, Package

# ---------------------------------------------------------------- instances


def list_instances(s: Session) -> list[IntegrationServerInstance]:
    return list(s.scalars(select(IntegrationServerInstance).order_by(IntegrationServerInstance.name)))


def get_instance(s: Session, iid: str) -> IntegrationServerInstance | None:
    return s.get(IntegrationServerInstance, iid)


def instance_name_taken(s: Session, name: str, exclude_id: str | None = None) -> bool:
    q = select(IntegrationServerInstance.id).where(IntegrationServerInstance.name == name)
    if exclude_id:
        q = q.where(IntegrationServerInstance.id != exclude_id)
    return s.scalar(q) is not None


# ----------------------------------------------------------------- packages


def normalize_ticket(raw: str | None) -> str:
    """Canonical form of a ticket as typed by a user: stripped and upper-case, the way
    ``asset_ticket.ticket`` is stored. '' means "no ticket filter"."""
    return (raw or "").strip().upper()


def ticket_asset_ids_query(instance_id: str | None, ticket: str | None):
    """Subquery of ids of the assets that carry exactly this ticket (whole name, case-insensitive:
    ``xyz-1`` matches ``XYZ-1`` but never ``XYZ-10``). Use as ``Asset.id.in_(...)``.

    It does not look at ``removed_at``; combine it with the usual alive filter. ``instance_id=None``
    spans all instances."""
    q = select(AssetTicket.asset_id).where(AssetTicket.ticket == normalize_ticket(ticket))
    if instance_id:
        q = q.where(AssetTicket.instance_id == instance_id)
    return q


def _asset_alive(instance_id: str):
    return (Asset.instance_id == instance_id, Asset.removed_at.is_(None))


def list_packages(
    s: Session, iid: str, limit: int, offset: int, ticket: str | None = None
) -> tuple[list[dict], int]:
    base = [Package.instance_id == iid, Package.removed_at.is_(None)]
    if normalize_ticket(ticket):
        base.append(
            Package.name.in_(
                select(Asset.package_name).where(
                    *_asset_alive(iid), Asset.id.in_(ticket_asset_ids_query(iid, ticket))
                )
            )
        )
    total = s.scalar(select(func.count()).select_from(Package).where(*base)) or 0
    pkgs = list(
        s.scalars(
            select(Package).where(*base).order_by(Package.name).limit(limit).offset(offset)
        )
    )
    names = [p.name for p in pkgs]
    stats: dict[str, tuple[int, int]] = {}
    if names:
        err = func.sum(
            func.iif(
                or_(Asset.references_error.is_not(None), Asset.dependents_error.is_not(None)), 1, 0
            )
        )
        rows = s.execute(
            select(Asset.package_name, func.count(), err)
            .where(*_asset_alive(iid), Asset.package_name.in_(names))
            .group_by(Asset.package_name)
        )
        stats = {r[0]: (r[1], int(r[2] or 0)) for r in rows}
    out = []
    for p in pkgs:
        n, e = stats.get(p.name, (0, 0))
        out.append(
            {
                "id": p.id,
                "name": p.name,
                "version": p.version,
                "enabled": p.enabled,
                "description": p.description,
                "asset_count": n,
                "last_scanned_at": p.last_scanned_at,
                "coverage": {
                    "assets_total": n,
                    "assets_with_dependency_errors": e,
                    "ratio": round((n - e) / n, 4) if n else 1.0,
                },
            }
        )
    return out, total


def package_exists(s: Session, iid: str, name: str) -> bool:
    return (
        s.scalar(
            select(Package.id).where(
                Package.instance_id == iid, Package.name == name, Package.removed_at.is_(None)
            )
        )
        is not None
    )


def package_tree(
    s: Session, iid: str, package: str, path: str, ticket: str | None = None
) -> list[dict]:
    """One lazy level. ``path`` is a dot-separated namespace prefix ('' = top). With ``ticket``
    only ticketed entities, and the folders leading to them, are listed and counted."""
    path = path.strip(".")
    alive = [*_asset_alive(iid), Asset.package_name == package]
    if normalize_ticket(ticket):
        alive.append(Asset.id.in_(ticket_asset_ids_query(iid, ticket)))
    rows = s.execute(
        select(Asset.namespace_path, func.count()).where(*alive).group_by(Asset.namespace_path)
    ).all()
    prefix = f"{path}." if path else ""
    folders: dict[str, set[str]] = {}  # segment -> distinct immediate children
    direct_assets = 0
    for ns, cnt in rows:
        ns = ns or ""
        if ns == path:
            direct_assets += cnt
            continue
        if not ns.startswith(prefix):
            continue
        parts = ns[len(prefix):].split(".")
        children = folders.setdefault(parts[0], set())
        if len(parts) > 1:
            children.add("f:" + parts[1])
        else:
            children.add(f"a:{ns}")  # assets directly inside this folder (counted below)
    nodes: list[dict] = []
    for seg in sorted(folders, key=str.lower):
        full = prefix + seg
        count = 0
        for ns, cnt in rows:
            ns = ns or ""
            if ns == full:
                count += cnt
        sub = {c for c in folders[seg] if c.startswith("f:")}
        nodes.append(
            {
                "kind": "folder",
                "key": full,
                "label": seg,
                "child_count": count + len(sub),
            }
        )
    if direct_assets:
        for a in s.execute(
            select(Asset.id, Asset.name, Asset.asset_type)
            .where(*alive, Asset.namespace_path == path)
            .order_by(func.lower(Asset.name), Asset.asset_type)
        ):
            nodes.append(
                {
                    "kind": "asset",
                    "key": f"asset:{a.id}",
                    "label": a.name,
                    "asset_type": a.asset_type,
                    "asset_id": a.id,
                }
            )
    return nodes


_TICKET_KEY_RE = re.compile(r"^([A-Z][A-Z0-9]*)-([0-9]+)$")


def ticket_sort_key(ticket: str) -> tuple:
    """Natural order of ticket numbers: by prefix, then by number (``XYZ-2`` before ``XYZ-10``).
    Anything not shaped like a ticket sorts after the prefix group by plain text."""
    m = _TICKET_KEY_RE.match(ticket)
    return (m.group(1), 0, int(m.group(2)), ticket) if m else (ticket, 1, 0, ticket)


def package_tickets(s: Session, iid: str, package: str) -> list[dict]:
    """Distinct tickets of the package's non-removed assets with how many of them carry each one,
    naturally sorted. One grouped query (``asset_ticket`` joined to ``asset``), no IN list."""
    rows = s.execute(
        select(AssetTicket.ticket, func.count(Asset.id))
        .join(Asset, Asset.id == AssetTicket.asset_id)
        .where(*_asset_alive(iid), Asset.package_name == package, AssetTicket.instance_id == iid)
        .group_by(AssetTicket.ticket)
    ).all()
    return [{"ticket": t, "asset_count": n} for t, n in sorted(rows, key=lambda r: ticket_sort_key(r[0]))]


# ------------------------------------------------------------------- assets


def tickets_by_asset(s: Session, asset_ids: list[str]) -> dict[str, list[str]]:
    """Sorted ticket numbers per asset, one query for a whole page."""
    out: dict[str, list[str]] = {}
    for i in range(0, len(asset_ids), 500):
        rows = s.execute(select(AssetTicket.asset_id, AssetTicket.ticket)
                         .where(AssetTicket.asset_id.in_(asset_ids[i:i + 500])).order_by(AssetTicket.ticket))
        for aid, t in rows:
            out.setdefault(aid, []).append(t)
    return out


def get_asset(s: Session, asset_id: str) -> Asset | None:
    return s.scalar(select(Asset).where(Asset.id == asset_id, Asset.removed_at.is_(None)))


def _apply_filters(q, *, package=None, type_=None, deprecated=None, extraction_status=None,
                   ticket=None, instance_id=None):
    if normalize_ticket(ticket):
        q = q.where(Asset.id.in_(ticket_asset_ids_query(instance_id, ticket)))
    if package:
        q = q.where(Asset.package_name == package)
    if type_:
        q = q.where(Asset.asset_type == type_)
    if deprecated is not None:
        q = q.where(Asset.deprecated.is_(deprecated) if deprecated else
                    or_(Asset.deprecated.is_(False), Asset.deprecated.is_(None)))
    if extraction_status:
        q = q.where(Asset.extraction_status == extraction_status)
    return q


def list_assets(
    s: Session, iid: str, *, package, type_, limit, offset, with_errors: bool = False,
    ticket: str | None = None,
) -> tuple[list[Asset], int]:
    q = _apply_filters(
        select(Asset).where(*_asset_alive(iid)), package=package, type_=type_,
        ticket=ticket, instance_id=iid,
    )
    if with_errors:  # extraction problems or incomplete dependency information
        q = q.where(or_(Asset.extraction_status != "ok", Asset.references_error.is_not(None),
                        Asset.dependents_error.is_not(None)))
    total = s.scalar(select(func.count()).select_from(q.subquery())) or 0
    items = list(
        s.scalars(
            q.order_by(Asset.package_name, Asset.qualified_name, Asset.asset_type)
            .limit(limit)
            .offset(offset)
        )
    )
    return items, total


def asset_type_counts(s: Session, iid: str) -> list[dict]:
    rows = s.execute(
        select(Asset.asset_type, func.count())
        .where(*_asset_alive(iid))
        .group_by(Asset.asset_type)
        .order_by(func.count().desc(), Asset.asset_type)
    )
    return [{"asset_type": t, "count": c} for t, c in rows]


# ------------------------------------------------------------------- search


def _quote(tok: str) -> str:
    return '"' + tok.replace('"', '""') + '"'


def fts_query(q: str) -> str | None:
    """Build a syntax-safe FTS5 expression: every whitespace token becomes a quoted
    phrase (so ``: - " * ( )`` etc. are inert); the last token is a prefix match."""
    toks = [t for t in q.split() if re.search(r"\w", t)]
    if not toks:
        return None
    parts = [_quote(t) for t in toks[:-1]] + [_quote(toks[-1]) + "*"]
    return " AND ".join(parts)


def _like_escape(v: str) -> str:
    return v.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def has_trigram(s: Session) -> bool:
    return (
        s.scalar(text("SELECT 1 FROM sqlite_master WHERE type='table' AND name='asset_fts_trigram'"))
        is not None
    )


@dataclass
class SearchParams:
    q: str
    instance_id: str | None = None
    package: str | None = None
    type: str | None = None
    deprecated: bool | None = None
    extraction_status: str | None = None
    ticket: str | None = None
    limit: int = 100
    offset: int = 0


def search_assets(s: Session, p: SearchParams) -> tuple[list[Asset], int]:
    qs = p.q.replace("\x00", " ").strip()  # NUL would truncate LIKE patterns and match everything
    if not qs:
        return [], 0
    fts = fts_query(qs)
    binds: dict[str, object] = {}
    clauses: list[str] = []
    if fts:
        clauses.append("asset.rowid IN (SELECT rowid FROM asset_fts WHERE asset_fts MATCH :fts)")
        binds["fts"] = fts
    # Substring matching: trigram needs >= 3 chars; otherwise / if absent use LIKE.
    if len(qs) >= 3 and has_trigram(s):
        clauses.append(
            "asset.rowid IN (SELECT rowid FROM asset_fts_trigram "
            "WHERE asset_fts_trigram MATCH :tri)"
        )
        binds["tri"] = _quote(qs)
    else:
        clauses.append(
            "(asset.name LIKE :like ESCAPE '\\' OR asset.qualified_name LIKE :like ESCAPE '\\')"
        )
        binds["like"] = f"%{_like_escape(qs)}%"
    cond = text("(" + " OR ".join(clauses) + ")").bindparams(**binds)

    base = select(Asset).where(Asset.removed_at.is_(None), cond)
    if p.instance_id:
        base = base.where(Asset.instance_id == p.instance_id)
    base = _apply_filters(
        base,
        package=p.package,
        type_=p.type,
        deprecated=p.deprecated,
        extraction_status=p.extraction_status,
        ticket=p.ticket,
        instance_id=p.instance_id,
    )
    try:
        total = s.scalar(select(func.count()).select_from(base.subquery())) or 0
    except OperationalError:
        return [], 0
    lq = qs.lower()
    rank = text(
        "CASE WHEN lower(asset.name) = :lq THEN 0 "
        "WHEN lower(asset.qualified_name) = :lq THEN 1 "
        "WHEN lower(asset.name) LIKE :lpre ESCAPE '\\' THEN 2 "
        "WHEN lower(asset.name) LIKE :lsub ESCAPE '\\' THEN 3 "
        "WHEN lower(asset.qualified_name) LIKE :lsub ESCAPE '\\' THEN 4 ELSE 5 END"
    ).bindparams(lq=lq, lpre=f"{_like_escape(lq)}%", lsub=f"%{_like_escape(lq)}%")
    try:
        items = list(
            s.scalars(
                base.order_by(rank, func.length(Asset.name), Asset.qualified_name, Asset.id)
                .limit(p.limit)
                .offset(p.offset)
            )
        )
    except OperationalError:  # defensive: never surface FTS syntax errors
        return [], 0
    return items, total
