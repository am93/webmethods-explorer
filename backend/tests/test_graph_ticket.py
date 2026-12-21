"""Package graph seeded by a ticket number: ``seeds: ["ticket:<T>"]``."""
from __future__ import annotations

from datetime import UTC, datetime

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.dependencies import router
from app.database.database import create_db_engine, make_session_factory, run_migrations
from app.database.models import AssetTicket
from app.dependencies.graph_builder import build_graph
from app.dependencies.schemas import RelatedExpansion
from tests.test_dependencies_graph import World, req


@pytest.fixture
def sf(tmp_path):
    engine = create_db_engine(tmp_path / "t.db")
    run_migrations(engine)
    yield make_session_factory(engine)
    engine.dispose()


@pytest.fixture
def tw(sf):
    """A: a1 (T1), a3 (T1), a2 (none); B: b1 (T2); C: c1; D: d1; E: e1; G: g1 (T1, removed).

    a1 -> b1, a3 -> b1, a2 -> b1, a2 -> c1, a1 -> ghost (unresolved), a2 -> other (unresolved),
    d1 -> a1, e1 -> a2, g1 -> c1.
    """
    with sf() as s:
        w = World(s)

        def tagged(pkg, name, *tickets, **kw):
            a = w.asset(pkg, name, **kw)
            for t in tickets:
                s.add(AssetTicket(asset_id=a.id, instance_id=w.iid, ticket=t))
            s.flush()

        tagged("A", "a:a1", "T1")
        tagged("A", "a:a3", "T1")
        tagged("A", "a:a2")
        tagged("B", "b:b1", "T2")
        tagged("C", "c:c1")
        tagged("D", "d:d1")
        tagged("E", "e:e1")
        tagged("G", "g:g1", "T1", removed_at=datetime.now(UTC))
        for src, tgt in [("a:a1", "b:b1"), ("a:a3", "b:b1"), ("a:a2", "b:b1"), ("a:a2", "c:c1"),
                         ("d:d1", "a:a1"), ("e:e1", "a:a2"), ("g:g1", "c:c1")]:
            w.dep(src, tgt)
        w.dep("a:a1", "ghost:x", conf="unresolved", status="unresolved")
        w.dep("a:a2", "other:y", conf="unresolved", status="unresolved")
        s.commit()
        yield w


def pkg(**kw):
    return req(level="package", **kw)


def node_ids(g):
    return {n.id for n in g.nodes}


def edges(g):
    return {e.id: e for e in g.edges}


def aid(w, n):
    return f"asset:{w.ids[n]}"


def test_ticket_seed_outgoing_only_ticketed_entities(tw):
    g = build_graph(tw.s, pkg(seeds=["ticket:T1"]))
    ids = node_ids(g)
    assert {"pkg:A", "pkg:B"} <= ids
    assert "pkg:C" not in ids and "pkg:G" not in ids  # a2 -> C ignored; G's ticketed asset is removed
    assert edges(g)["pkg:A->pkg:B:references"].count == 2  # a1 and a3, not a2
    assert g.stats.unresolved == 1  # ghost (from a1) only, not other (from a2)


def test_plain_seed_unchanged(tw):
    g = build_graph(tw.s, pkg(seeds=["A"]))
    assert {"pkg:A", "pkg:B", "pkg:C"} <= node_ids(g)
    assert edges(g)["pkg:A->pkg:B:references"].count == 3
    assert g.stats.unresolved == 2


def test_ticket_is_case_insensitive_and_whole_name(tw):
    assert node_ids(build_graph(tw.s, pkg(seeds=["ticket: t1 "]))) == node_ids(
        build_graph(tw.s, pkg(seeds=["ticket:T1"])))
    assert build_graph(tw.s, pkg(seeds=["ticket:T"])).nodes == []


def test_ticket_seed_incoming(tw):
    g = build_graph(tw.s, pkg(seeds=["ticket:T1"], direction="incoming"))
    ids = node_ids(g)
    assert "pkg:D" in ids and "pkg:E" not in ids  # e1 uses a2, which has no ticket
    assert edges(g)["pkg:D->pkg:A:references"].count == 1


def test_neighbour_side_unrestricted_unless_ticket_seeded(tw):
    # B seeded by T2: incoming edges must start at a T1-entity of A only when A is ticket-seeded too
    g = build_graph(tw.s, pkg(seeds=["ticket:T2"], direction="incoming"))
    assert edges(g)["pkg:A->pkg:B:references"].count == 3  # A is just a neighbour
    g = build_graph(tw.s, pkg(seeds=["ticket:T2", "ticket:T1"], direction="incoming"))
    assert edges(g)["pkg:A->pkg:B:references"].count == 2


def test_combined_seeds_and_plain_seed_wins(tw):
    g = build_graph(tw.s, pkg(seeds=["ticket:T1", "D"]))
    assert {"pkg:A", "pkg:B", "pkg:D"} <= node_ids(g)
    assert edges(g)["pkg:D->pkg:A:references"].count == 1
    assert "pkg:C" not in node_ids(g)
    for seeds in (["ticket:T1", "A"], ["A", "ticket:T1"]):
        g = build_graph(tw.s, pkg(seeds=seeds))
        assert "pkg:C" in node_ids(g)
        assert edges(g)["pkg:A->pkg:B:references"].count == 3


def test_expanding_ticket_package_shows_only_ticketed_entities(tw):
    g = build_graph(tw.s, pkg(seeds=["ticket:T1"], expand_packages=["A"]))
    ids = node_ids(g)
    assert {aid(tw, "a:a1"), aid(tw, "a:a3")} <= ids
    assert aid(tw, "a:a2") not in ids and "pkg:C" not in ids
    es = edges(g)
    assert aid(tw, "a:a1") + "->pkg:B:references" in es
    assert not any(e.source == aid(tw, "a:a2") for e in g.edges)
    # without the ticket all three entities show up
    g = build_graph(tw.s, pkg(seeds=["A"], expand_packages=["A"]))
    assert aid(tw, "a:a2") in node_ids(g)


def test_expand_related_keeps_restriction(tw):
    rel = [RelatedExpansion(anchor="A", package="B", direction="outgoing")]
    g = build_graph(tw.s, pkg(seeds=["ticket:T1"], expand_related=rel))
    b1 = {n.id: n for n in g.nodes}[aid(tw, "b:b1")]
    assert {r.label for r in b1.related} == {"a1", "a3"}
    assert edges(g)["pkg:A->" + aid(tw, "b:b1") + ":references"].count == 2
    g = build_graph(tw.s, pkg(seeds=["A"], expand_related=rel))
    assert edges(g)["pkg:A->" + aid(tw, "b:b1") + ":references"].count == 3



def test_toggle_on_reference_never_draws_other_reference(tw):
    """The chevron on reference A (references A and B): for reference neighbour B the entry is reversed (A's own
    entities related to B); non-reference neighbour D keeps the usual entry (D's entities related to A)."""
    rel = [RelatedExpansion(anchor="B", package="A", direction="incoming"),
           RelatedExpansion(anchor="A", package="D", direction="incoming")]
    g = build_graph(tw.s, pkg(seeds=["ticket:T1", "ticket:T2"], expand_related=rel))
    assets = {n.id for n in g.nodes if n.kind == "asset"}
    assert assets == {aid(tw, "a:a1"), aid(tw, "a:a3"), aid(tw, "d:d1")}  # A's ticketed entities; nothing of B
    assert aid(tw, "a:a1") + "->pkg:B:references" in edges(g)
    # a plain seed is not restricted
    g = build_graph(tw.s, pkg(seeds=["A"], expand_related=rel[:1]))
    assert {n.id for n in g.nodes if n.kind == "asset"} == {aid(tw, "a:a1"), aid(tw, "a:a2"), aid(tw, "a:a3")}


def test_unknown_ticket_is_empty(tw):
    g = build_graph(tw.s, pkg(seeds=["ticket:NOPE-1"]))
    assert g.nodes == [] and g.edges == []
    assert build_graph(tw.s, pkg(seeds=["ticket:"])).nodes == []


@pytest.mark.parametrize("seed", [
    "ticket:'; DROP TABLE asset;--", "ticket:%", "ticket:_1", "ticket:\x00", "ticket:" + "X" * 5000,
])
def test_hostile_ticket_is_non_match_not_500(sf, tw, seed):
    app = FastAPI()
    app.state.session_factory = sf
    app.include_router(router)
    c = TestClient(app)
    r = c.post("/api/dependencies/graph", json={
        "instance_id": "i1", "level": "package", "seeds": [seed], "direction": "both"})
    assert r.status_code == 200, r.text
    assert r.json()["nodes"] == []
    r = c.post("/api/dependencies/graph", json={
        "instance_id": "i1", "level": "package", "seeds": [seed, "ticket:T1"]})
    assert {n["id"] for n in r.json()["nodes"]} >= {"pkg:A", "pkg:B"}  # asset table still there
