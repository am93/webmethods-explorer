"""Backend graph construction: bounded BFS over the dependency table.

Direction convention: edges point CONSUMER -> DEPENDENCY. "outgoing" from X
follows what X uses; "incoming" follows what uses X.
"""
from __future__ import annotations

import hashlib
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, field

from sqlalchemy import Select, and_, case, func, or_, select, tuple_
from sqlalchemy.orm import Session, aliased

from app.database.models import Asset, Dependency, Package
from app.database.repository import normalize_ticket, ticket_asset_ids_query
from app.dependencies.resolver import CONFIDENCE_RANK, coverage_by_package
from app.dependencies.schemas import (
    GraphEdge,
    GraphFilters,
    GraphNode,
    GraphRequest,
    GraphResponse,
    GraphStats,
    RelatedRef,
)

CHUNK = 500
EXPANSION_ROW_CAP = 20000
STATUS_RANK = {"resolved": 0, "unresolved": 1, "error": 2}


def unresolved_node_id(target_ref: str | None) -> str:
    return "unres:" + hashlib.sha1((target_ref or "").encode()).hexdigest()[:16]  # noqa: S324


def weakest_confidence(a: str, b: str) -> str:
    """Weakest wins; an aggregate is never stronger than its weakest member."""
    return a if CONFIDENCE_RANK.get(a, 9) >= CONFIDENCE_RANK.get(b, 9) else b


def _chunks(items: list[str]) -> Iterator[list[str]]:
    for i in range(0, len(items), CHUNK):
        yield items[i : i + CHUNK]


@dataclass
class _Edge:
    id: str
    source: str
    target: str
    relationship_type: str
    confidence: str
    resolution_status: str
    methods: set[str] = field(default_factory=set)
    count: int = 0
    has_error: bool = False


class _Acc:
    def __init__(self, max_nodes: int):
        self.max_nodes = max_nodes
        self.nodes: dict[str, GraphNode] = {}
        self.edges: dict[str, _Edge] = {}
        self.truncated = False

    def add_node(self, node: GraphNode) -> bool:
        if node.id in self.nodes:
            return True
        if len(self.nodes) >= self.max_nodes:
            self.truncated = True
            return False
        self.nodes[node.id] = node
        return True

    def add_edge(
        self, source: str, target: str, rel: str, conf: str, status: str,
        methods: Iterable[str], count: int, has_error: bool,
    ) -> None:
        eid = f"{source}->{target}:{rel}"
        e = self.edges.get(eid)
        if e is None:
            e = self.edges[eid] = _Edge(eid, source, target, rel, conf, status)
        else:
            e.confidence = weakest_confidence(e.confidence, conf)
            if STATUS_RANK.get(status, 0) > STATUS_RANK.get(e.resolution_status, 0):
                e.resolution_status = status
        e.methods.update(methods)
        e.count += count
        e.has_error = e.has_error or has_error or status == "error"

    def response(self) -> GraphResponse:
        edges = [
            GraphEdge(
                id=e.id, source=e.source, target=e.target,
                relationship_type=e.relationship_type, confidence=e.confidence,
                resolution_status=e.resolution_status,
                discovery_methods=sorted(e.methods), count=e.count, has_error=e.has_error,
            )
            for e in self.edges.values()
        ]
        nodes = list(self.nodes.values())
        return GraphResponse(
            nodes=nodes, edges=edges, truncated=self.truncated,
            stats=GraphStats(
                nodes=len(nodes), edges=len(edges),
                unresolved=sum(1 for n in nodes if n.kind == "unresolved"),
            ),
        )


def _edge_filters(stmt: Select, f: GraphFilters) -> Select:
    if f.hide_intra_package:
        stmt = stmt.where(
            or_(Dependency.target_package.is_(None), Dependency.source_package != Dependency.target_package)
        )
    if f.relationship_types:
        stmt = stmt.where(Dependency.relationship_type.in_(f.relationship_types))
    if f.discovery_methods:
        stmt = stmt.where(Dependency.discovery_method.in_(f.discovery_methods))
    if f.confidences:
        stmt = stmt.where(Dependency.confidence.in_(f.confidences))
    if f.resolution_statuses:
        stmt = stmt.where(Dependency.resolution_status.in_(f.resolution_statuses))
    return stmt


def _asset_node(a: Asset) -> GraphNode:
    return GraphNode(
        id=f"asset:{a.id}", kind="asset", label=a.name, package=a.package_name,
        asset_type=a.asset_type, asset_id=a.id, extraction_status=a.extraction_status,
    )


def _unres_node(ref: str | None) -> GraphNode:
    return GraphNode(
        id=unresolved_node_id(ref), kind="unresolved", label=ref or "(unknown)",
        extraction_status=None,
    )


def unresolved_group(ref: str | None) -> str:
    """Package-level view: unresolved references are grouped by the first part of the name
    (``pub.string:concat`` -> ``pub``) so hundreds of built-in calls do not become hundreds of boxes."""
    head = (ref or "").split(":", 1)[0].split(".", 1)[0].strip()
    return head or "(unknown)"


def _unres_group_node(ref: str | None) -> GraphNode:
    g = unresolved_group(ref)
    return GraphNode(
        id=unresolved_node_id(f"group:{g}"), kind="unresolved", label=f"{g}.* (unresolved)",
        extraction_status=None,
    )


# --------------------------------------------------------------------- entity


def _fetch_asset_edges(
    session: Session, instance_id: str, frontier: list[str], direction: str, f: GraphFilters
) -> list[Dependency]:
    rows: dict[int, Dependency] = {}
    for chunk in _chunks(frontier):
        conds = []
        if direction in ("outgoing", "both"):
            conds.append(Dependency.source_asset_id.in_(chunk))
        if direction in ("incoming", "both"):
            conds.append(Dependency.target_asset_id.in_(chunk))
        stmt = _edge_filters(
            select(Dependency).where(Dependency.instance_id == instance_id, or_(*conds)), f
        ).order_by(Dependency.id)
        for d in session.execute(stmt).scalars():
            rows[d.id] = d
    return sorted(rows.values(), key=lambda d: d.id)


def build_entity_graph(session: Session, req: GraphRequest) -> GraphResponse:
    f = req.filters
    acc = _Acc(req.max_nodes)
    assets: dict[str, Asset] = {}

    def load(ids: Iterable[str]) -> None:
        need = [i for i in set(ids) if i not in assets]
        for chunk in _chunks(need):
            for a in session.execute(
                select(Asset).where(Asset.instance_id == req.instance_id, Asset.id.in_(chunk))
            ).scalars():
                assets[a.id] = a

    def allowed(a: Asset | None) -> bool:
        if a is None or a.removed_at is not None:
            return False
        if f.asset_types and a.asset_type not in f.asset_types:
            return False
        return not (f.packages and a.package_name not in f.packages)

    load(req.seeds)
    frontier: list[str] = []
    for sid in dict.fromkeys(req.seeds):
        a = assets.get(sid)
        if a is None or a.removed_at is not None:
            continue
        if acc.add_node(_asset_node(a)):
            frontier.append(sid)

    visited = set(frontier)
    out_ok = req.direction in ("outgoing", "both")
    in_ok = req.direction in ("incoming", "both")

    counted: set[int] = set()  # "both" fetches a row again from its other end
    for _ in range(req.depth):
        if not frontier:
            break
        fset = set(frontier)
        rows = _fetch_asset_edges(session, req.instance_id, frontier, req.direction, f)
        load(x for d in rows for x in (d.source_asset_id, d.target_asset_id) if x)
        nxt: list[str] = []
        for d in rows:
            if d.id in counted:
                continue
            src, tgt = d.source_asset_id, d.target_asset_id
            src_node, tgt_node = f"asset:{src}", None
            # source end
            if f"asset:{src}" not in acc.nodes:
                if not (in_ok and tgt in fset and allowed(assets.get(src))):
                    continue
                if not acc.add_node(_asset_node(assets[src])):
                    continue
                visited.add(src)
                nxt.append(src)
            # target end
            if tgt is None:
                if not (out_ok and src in fset):
                    continue
                n = _unres_node(d.target_ref)
                if not acc.add_node(n):
                    continue
                tgt_node = n.id
            else:
                if f"asset:{tgt}" not in acc.nodes:
                    if not (out_ok and src in fset and allowed(assets.get(tgt))):
                        continue
                    if not acc.add_node(_asset_node(assets[tgt])):
                        continue
                    visited.add(tgt)
                    nxt.append(tgt)
                tgt_node = f"asset:{tgt}"
            counted.add(d.id)
            acc.add_edge(
                src_node, tgt_node, d.relationship_type, d.confidence, d.resolution_status,
                [d.discovery_method], 1, d.resolution_status == "error",
            )
        frontier = nxt

    return acc.response()


# -------------------------------------------------------------------- package


def _pkg_node(name: str, expanded: bool, coverage: dict) -> GraphNode:
    cov = coverage.get(name)
    return GraphNode(
        id=f"pkg:{name}", kind="package", label=name, package=name,
        expandable=True, expanded=expanded,
        coverage=float(cov["ratio"]) if cov else None,
    )


TICKET_SEED = "ticket:"
TICKET_MAX_LEN = 64  # asset_ticket.ticket is String(64): anything longer can never match


class _TicketScope:
    """Package seeds given as ``ticket:<T>``.

    ``seeds``: the packages that hold a non-removed asset carrying ``T`` (whole name,
    case-insensitive). ``restricted``: those of them not also seeded plainly; in such a package
    only the entities with one of its seeding tickets count (edges, neighbours, expansion).
    """

    def __init__(self, session: Session, instance_id: str, raw_seeds: list[str], plain: set[str]):
        self.instance_id = instance_id
        self.seeds: list[str] = []
        self.restricted: dict[str, set[str]] = {}
        for raw in dict.fromkeys(raw_seeds):
            if not raw.startswith(TICKET_SEED):
                continue
            ticket = normalize_ticket(raw[len(TICKET_SEED):])
            if not ticket or len(ticket) > TICKET_MAX_LEN:
                continue  # never a match: no error, just nothing
            pkgs = session.execute(
                select(Asset.package_name).where(
                    Asset.instance_id == instance_id, Asset.removed_at.is_(None),
                    Asset.id.in_(ticket_asset_ids_query(instance_id, ticket)),
                ).distinct().order_by(Asset.package_name)
            ).scalars()
            for p in pkgs:
                self.seeds.append(p)
                if p not in plain:
                    self.restricted.setdefault(p, set()).add(ticket)

    def allowed_assets(self):
        """Subquery: ids of the entities that count inside the restricted packages."""
        by_ticket: dict[str, list[str]] = {}
        for p, tickets in self.restricted.items():
            for t in tickets:
                by_ticket.setdefault(t, []).append(p)
        return select(Asset.id).where(
            Asset.instance_id == self.instance_id, Asset.removed_at.is_(None),
            or_(*(
                and_(Asset.package_name.in_(sorted(ps)),
                     Asset.id.in_(ticket_asset_ids_query(self.instance_id, t)))
                for t, ps in sorted(by_ticket.items())
            )),
        )

    def side(self, pkg_col, asset_col):
        """Condition: this endpoint is outside every restricted package, or a ticketed entity."""
        names = sorted(self.restricted)
        return or_(pkg_col.is_(None), pkg_col.not_in(names), asset_col.in_(self.allowed_assets()))

    def dependency_cond(self):
        """Dependency rows that count: each endpoint in a restricted package is ticketed.
        ``None`` when nothing is restricted (the query stays exactly as without tickets)."""
        if not self.restricted:
            return None
        return and_(
            self.side(Dependency.source_package, Dependency.source_asset_id),
            self.side(Dependency.target_package, Dependency.target_asset_id),
        )

    def asset_cond(self):
        if not self.restricted:
            return None
        return self.side(Asset.package_name, Asset.id)


def _aggregate_package_edges(
    session: Session, instance_id: str, frontier: list[str], direction: str, f: GraphFilters,
    restrict=None,
) -> list[tuple]:
    """SQL aggregation: rows of (src_pkg, tgt_pkg|None, ref|None, rel, conf, method,
    status, count, has_error)."""
    tgt_ref = case((Dependency.target_package.is_(None), Dependency.target_ref), else_=None)
    cols = [
        Dependency.source_package, Dependency.target_package, tgt_ref,
        Dependency.relationship_type, Dependency.confidence, Dependency.discovery_method,
        Dependency.resolution_status,
    ]
    err = func.max(case((Dependency.resolution_status == "error", 1), else_=0))
    result: list[tuple] = []
    for chunk in _chunks(frontier):
        conds = []
        if direction in ("outgoing", "both"):
            conds.append(Dependency.source_package.in_(chunk))
        if direction in ("incoming", "both"):
            conds.append(Dependency.target_package.in_(chunk))
        stmt = select(*cols, func.count(), err).where(
            Dependency.instance_id == instance_id, or_(*conds)
        )
        if restrict is not None:
            stmt = stmt.where(restrict)
        if f.asset_types:
            src_a, tgt_a = aliased(Asset), aliased(Asset)
            stmt = (
                stmt.join(src_a, src_a.id == Dependency.source_asset_id)
                .outerjoin(tgt_a, tgt_a.id == Dependency.target_asset_id)
                .where(
                    src_a.asset_type.in_(f.asset_types),
                    or_(tgt_a.id.is_(None), tgt_a.asset_type.in_(f.asset_types)),
                )
            )
        stmt = _edge_filters(stmt, f).group_by(*cols)
        result.extend(tuple(r) for r in session.execute(stmt))
    return result


def build_package_graph(session: Session, req: GraphRequest) -> GraphResponse:
    f = req.filters
    acc = _Acc(req.max_nodes)
    expand = set(req.expand_packages)
    out_ok = req.direction in ("outgoing", "both")
    in_ok = req.direction in ("incoming", "both")

    known = set(
        session.execute(
            select(Asset.package_name).where(Asset.instance_id == req.instance_id).distinct()
        ).scalars()
    )
    known |= set(
        session.execute(
            select(Package.name).where(Package.instance_id == req.instance_id)
        ).scalars()
    )
    plain = {s for s in req.seeds if not s.startswith(TICKET_SEED) and s in known}
    tickets = _TicketScope(session, req.instance_id, req.seeds, plain)
    restrict = tickets.dependency_cond()
    # plain seeds first (request order), then the packages found by ticket (by name)
    named = [s for s in req.seeds if not s.startswith(TICKET_SEED)]
    seeds = [s for s in dict.fromkeys([*named, *tickets.seeds]) if s in known]
    visited: set[str] = set()
    frontier: list[str] = []
    for s in seeds:
        if acc.add_node(_pkg_node(s, s in expand, {})):
            visited.add(s)
            frontier.append(s)

    # Keyed by the group columns: a group fetched again (next level, or another chunk) already
    # carries its full count, so it replaces rather than adds.
    edge_rows: dict[tuple, tuple] = {}
    for _ in range(req.depth):
        if not frontier:
            break
        fset = set(frontier)
        rows = _aggregate_package_edges(
            session, req.instance_id, frontier, req.direction, f, restrict
        )
        nxt: list[str] = []
        for row in rows:
            src, tgt = row[0], row[1]
            if tgt is None:
                if not (out_ok and src in fset and src in visited):
                    continue
            elif src == tgt:
                edge_rows[row[:7]] = row
                continue
            # discover neighbour packages
            if src not in visited:
                if not (in_ok and tgt in fset) or (f.packages and src not in f.packages):
                    continue
                if not acc.add_node(_pkg_node(src, src in expand, {})):
                    continue
                visited.add(src)
                nxt.append(src)
            if tgt is not None and tgt not in visited:
                if not (out_ok and src in fset) or (f.packages and tgt not in f.packages):
                    continue
                if not acc.add_node(_pkg_node(tgt, tgt in expand, {})):
                    continue
                visited.add(tgt)
                nxt.append(tgt)
            edge_rows[row[:7]] = row
        frontier = nxt

    expanded_pkgs = expand & visited
    drawn: set[tuple[int, str, str]] = set()  # (dependency id, source node, target node)
    covered = _expand_related(session, req, acc, visited, tickets, drawn) if req.expand_related else set()
    # Aggregated package edges (skip those touching expanded packages and self loops).
    for src, tgt, ref, rel, conf, method, status, cnt, err in edge_rows.values():
        if src in expanded_pkgs or tgt in expanded_pkgs or src == tgt or (src, tgt) in covered:
            continue
        if src not in visited or (tgt is not None and tgt not in visited):
            continue
        if tgt is None:
            n = _unres_group_node(ref)
            if not acc.add_node(n):
                continue
            tnode = n.id
        else:
            tnode = f"pkg:{tgt}"
        acc.add_edge(f"pkg:{src}", tnode, rel, conf, status, [method], cnt, bool(err))

    if expanded_pkgs:
        _expand(session, req, acc, visited, expanded_pkgs, tickets, drawn)

    cov = coverage_by_package(session, req.instance_id, list(visited))
    for node in acc.nodes.values():
        if node.kind == "package" and node.package in cov:
            node.coverage = float(cov[node.package]["ratio"])
    return acc.response()


RELATED_CAP = 25  # counterpart entities listed per entity (hover info)


def _expand_related(
    session: Session, req: GraphRequest, acc: _Acc, visited: set[str], tickets: _TicketScope,
    drawn: set[tuple[int, str, str]],
) -> set[tuple[str, str]]:
    """Add only the entities of a package that are related to a reference (anchor) package.

    Returns the (source package, target package) pairs now drawn at entity level, so the aggregated
    package edge between them is not drawn a second time.
    """
    f = req.filters
    out_pairs = {(e.anchor, e.package) for e in req.expand_related if e.direction == "outgoing"}
    in_pairs = {(e.package, e.anchor) for e in req.expand_related if e.direction == "incoming"}
    pairs = out_pairs | in_pairs
    # Packages in the expansion read as "open" (chevron down) and must exist as boxes.
    for e in req.expand_related:
        for name in (e.anchor, e.package):
            if acc.add_node(_pkg_node(name, False, {})):
                visited.add(name)
                acc.nodes[f"pkg:{name}"].related_open = True
    stmt = select(Dependency).where(
        Dependency.instance_id == req.instance_id,
        Dependency.source_asset_id.is_not(None),
        Dependency.target_asset_id.is_not(None),
        tuple_(Dependency.source_package, Dependency.target_package).in_(sorted(pairs)),
    )
    if (restrict := tickets.dependency_cond()) is not None:
        stmt = stmt.where(restrict)
    stmt = _edge_filters(stmt, f).order_by(Dependency.id).limit(EXPANSION_ROW_CAP + 1)
    rows = list(session.execute(stmt).scalars())
    if len(rows) > EXPANSION_ROW_CAP:
        rows = rows[:EXPANSION_ROW_CAP]
        acc.truncated = True
    ids = {x for d in rows for x in (d.source_asset_id, d.target_asset_id) if x}
    assets: dict[str, Asset] = {}
    for chunk in _chunks(list(ids)):
        for a in session.execute(select(Asset).where(Asset.id.in_(chunk))).scalars():
            assets[a.id] = a

    def ok(a: Asset | None) -> bool:
        if a is None or a.removed_at is not None:
            return False
        return not (f.asset_types and a.asset_type not in f.asset_types)

    shown: set[tuple[str, str]] = set()
    seen_rel: set[tuple[str, str, str, str]] = set()

    def show(entity: Asset, other: Asset, kind: str, rel: str) -> str | None:
        if not acc.add_node(_asset_node(entity)):
            return None
        node = acc.nodes[f"asset:{entity.id}"]
        key = (entity.id, other.id, kind, rel)
        if key not in seen_rel and len(node.related) < RELATED_CAP:
            seen_rel.add(key)
            node.related.append(RelatedRef(direction=kind, package=other.package_name, label=other.name,  # type: ignore[arg-type]
                                           qualified_name=other.qualified_name, relationship_type=rel))
        return node.id

    for d in rows:
        src, tgt = assets.get(d.source_asset_id), assets.get(d.target_asset_id)
        if not (ok(src) and ok(tgt)):
            continue
        pair = (d.source_package, d.target_package or "")
        if pair in out_pairs:  # the target is the entity of interest, consumed from the anchor
            nid = show(tgt, src, "used_by", d.relationship_type)
            if nid:
                acc.add_edge(f"pkg:{pair[0]}", nid, d.relationship_type, d.confidence, d.resolution_status,
                             [d.discovery_method], 1, d.resolution_status == "error")
                drawn.add((d.id, f"pkg:{pair[0]}", nid))
                shown.add(pair)
        if pair in in_pairs:  # the source is the entity of interest, it consumes the anchor
            nid = show(src, tgt, "uses", d.relationship_type)
            if nid:
                acc.add_edge(nid, f"pkg:{pair[1]}", d.relationship_type, d.confidence, d.resolution_status,
                             [d.discovery_method], 1, d.resolution_status == "error")
                drawn.add((d.id, nid, f"pkg:{pair[1]}"))
                shown.add(pair)
    return shown


def _expand(
    session: Session, req: GraphRequest, acc: _Acc, visited: set[str], expanded: set[str],
    tickets: _TicketScope, drawn: set[tuple[int, str, str]],
) -> None:
    f = req.filters
    stmt = select(Dependency).where(
        Dependency.instance_id == req.instance_id,
        or_(Dependency.source_package.in_(expanded), Dependency.target_package.in_(expanded)),
        Dependency.source_package.in_(visited),
        or_(Dependency.target_package.is_(None), Dependency.target_package.in_(visited)),
    )
    if (restrict := tickets.dependency_cond()) is not None:
        stmt = stmt.where(restrict)
    stmt = _edge_filters(stmt, f).order_by(Dependency.id).limit(EXPANSION_ROW_CAP + 1)
    rows = list(session.execute(stmt).scalars())
    if len(rows) > EXPANSION_ROW_CAP:
        rows = rows[:EXPANSION_ROW_CAP]
        acc.truncated = True

    ids = {x for d in rows for x in (d.source_asset_id, d.target_asset_id) if x}
    assets: dict[str, Asset] = {}
    for chunk in _chunks(list(ids)):
        for a in session.execute(select(Asset).where(Asset.id.in_(chunk))).scalars():
            assets[a.id] = a

    def ok(a: Asset | None) -> bool:
        if a is None or a.removed_at is not None:
            return False
        return not (f.asset_types and a.asset_type not in f.asset_types)

    def endpoint(asset_id: str, pkg: str) -> str | None:
        if pkg in expanded:
            a = assets.get(asset_id)
            if not ok(a):
                return None
            return _asset_node(a).id if acc.add_node(_asset_node(a)) else None
        return f"pkg:{pkg}"

    for d in rows:
        src_exp = d.source_package in expanded
        tgt_exp = d.target_package in expanded
        if not (src_exp or tgt_exp):
            continue
        s = endpoint(d.source_asset_id, d.source_package)
        if s is None:
            continue
        if d.target_asset_id is None:
            n = _unres_node(d.target_ref)
            if not acc.add_node(n):
                continue
            t: str | None = n.id
        else:
            t = endpoint(d.target_asset_id, d.target_package or "")
        if t is None or (d.id, s, t) in drawn:
            continue
        acc.add_edge(
            s, t, d.relationship_type, d.confidence, d.resolution_status,
            [d.discovery_method], 1, d.resolution_status == "error",
        )

    # Show remaining assets of expanded packages while budget allows.
    budget = acc.max_nodes - len(acc.nodes)
    if budget <= 0:
        acc.truncated = acc.truncated or True
        return
    stmt2 = select(Asset).where(
        Asset.instance_id == req.instance_id,
        Asset.package_name.in_(expanded),
        Asset.removed_at.is_(None),
    )
    if f.asset_types:
        stmt2 = stmt2.where(Asset.asset_type.in_(f.asset_types))
    if (only := tickets.asset_cond()) is not None:
        stmt2 = stmt2.where(only)
    stmt2 = stmt2.order_by(Asset.qualified_name).limit(budget + len(acc.nodes) + 1)
    for a in session.execute(stmt2).scalars():
        if f"asset:{a.id}" in acc.nodes:
            continue
        if not acc.add_node(_asset_node(a)):
            break


def build_graph(session: Session, req: GraphRequest) -> GraphResponse:
    if req.level == "entity":
        return build_entity_graph(session, req)
    return build_package_graph(session, req)


# ------------------------------------------------------------- flat edge lists


def traverse_edges(
    session: Session,
    instance_id: str,
    asset_id: str,
    direction: str,
    depth: int,
    limit: int = 2000,
) -> tuple[list[Dependency], bool]:
    """BFS returning raw Dependency rows (cycle safe, de-duplicated)."""
    seen_rows: dict[int, Dependency] = {}
    visited = {asset_id}
    frontier = [asset_id]
    truncated = False
    for _ in range(depth):
        if not frontier:
            break
        rows = _fetch_asset_edges(
            session, instance_id, frontier, direction, GraphFilters()
        )
        nxt: list[str] = []
        for d in rows:
            if d.id in seen_rows:
                continue
            if len(seen_rows) >= limit:
                truncated = True
                break
            seen_rows[d.id] = d
            n = d.target_asset_id if direction == "outgoing" else d.source_asset_id
            if n and n not in visited:
                visited.add(n)
                nxt.append(n)
        if truncated:
            break
        frontier = nxt
    return sorted(seen_rows.values(), key=lambda d: d.id), truncated
