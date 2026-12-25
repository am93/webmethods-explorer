import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.dependencies import router
from app.database.database import create_db_engine, make_session_factory, run_migrations
from app.database.models import Asset, Dependency, IntegrationServerInstance, Package
from app.dependencies.analyzers import impact_analysis
from app.dependencies.graph_builder import build_graph, unresolved_node_id
from app.dependencies.resolver import (
    RawRef,
    coverage_by_package,
    resolve_references,
    store_dependencies,
)
from app.dependencies.schemas import GraphFilters, GraphRequest


@pytest.fixture
def sf(tmp_path):
    engine = create_db_engine(tmp_path / "t.db")
    run_migrations(engine)
    yield make_session_factory(engine)
    engine.dispose()


class World:
    def __init__(self, session):
        self.s = session
        self.iid = "i1"
        session.add(IntegrationServerInstance(
            id=self.iid, name="n", host="h", port=1, username="u"))
        session.flush()
        self.ids: dict[str, str] = {}

    def asset(self, pkg, name, typ="flowService", **kw):
        if not self.s.get(Package, f"p-{pkg}"):
            self.s.add(Package(id=f"p-{pkg}", instance_id=self.iid, name=pkg))
        a = Asset(instance_id=self.iid, package_name=pkg, qualified_name=name,
                  name=name.split(":")[-1], asset_type=typ, **kw)
        self.s.add(a)
        self.s.flush()
        self.ids[name] = a.id
        return a

    def dep(self, src, tgt, rel="references", conf="server_reported", method="server_reported",
            status="resolved", ref=None):
        sa = self.s.query(Asset).get(self.ids[src])
        ta = self.s.query(Asset).get(self.ids[tgt]) if tgt in self.ids else None
        self.s.add(Dependency(
            instance_id=self.iid, source_asset_id=sa.id,
            target_asset_id=ta.id if ta else None, source_package=sa.package_name,
            target_package=ta.package_name if ta else None,
            target_ref=ref or (None if ta else tgt), relationship_type=rel,
            discovery_method=method, evidence_source="t", confidence=conf,
            resolution_status=status))
        self.s.flush()


@pytest.fixture
def w(sf):
    with sf() as s:
        w = World(s)
        # A:a -> B:b -> C:c ; D:d -> B:b ; C:c -> A:a (cycle) ; A:a -> missing
        for pkg, name in [("A", "a:svc"), ("B", "b:svc"), ("C", "c:svc")]:
            w.asset(pkg, name)
        w.asset("D", "d:svc", "documentType")
        w.asset("A", "a:other")
        w.dep("a:svc", "b:svc")
        w.dep("b:svc", "c:svc", conf="inferred", method="inferred")
        w.dep("d:svc", "b:svc")
        w.dep("c:svc", "a:svc")
        w.dep("a:svc", "ghost:svc", conf="unresolved", method="server_reported",
              status="unresolved")
        w.dep("a:other", "b:svc")
        s.commit()
        yield w


def req(**kw):
    base = dict(instance_id="i1", level="entity", seeds=[], direction="outgoing", depth=1)
    base.update(kw)
    return GraphRequest(**base)


def aid(w, n):
    return f"asset:{w.ids[n]}"


def test_entity_outgoing_direct_and_unresolved(w):
    g = build_graph(w.s, req(seeds=[w.ids["a:svc"]]))
    ids = {n.id for n in g.nodes}
    assert ids == {aid(w, "a:svc"), aid(w, "b:svc"), unresolved_node_id("ghost:svc")}
    assert g.stats.unresolved == 1 and not g.truncated


def test_entity_incoming(w):
    g = build_graph(w.s, req(seeds=[w.ids["b:svc"]], direction="incoming"))
    assert {n.id for n in g.nodes} == {aid(w, x) for x in ("b:svc", "a:svc", "d:svc", "a:other")}


def test_multi_level_and_cycle_no_duplicates(w):
    g = build_graph(w.s, req(seeds=[w.ids["a:svc"]], depth=10))
    assert len({n.id for n in g.nodes}) == len(g.nodes)
    assert len({e.id for e in g.edges}) == len(g.edges)
    assert aid(w, "c:svc") in {n.id for n in g.nodes}
    assert any(e.source == aid(w, "c:svc") and e.target == aid(w, "a:svc") for e in g.edges)
    g2 = build_graph(w.s, req(seeds=[w.ids["a:svc"]], depth=1))
    assert aid(w, "c:svc") not in {n.id for n in g2.nodes}


def test_both_direction(w):
    g = build_graph(w.s, req(seeds=[w.ids["b:svc"]], direction="both"))
    assert {aid(w, "a:svc"), aid(w, "c:svc"), aid(w, "d:svc")} <= {n.id for n in g.nodes}


def test_filters(w):
    g = build_graph(w.s, req(seeds=[w.ids["b:svc"]], direction="incoming",
                             filters=GraphFilters(asset_types=["documentType"])))
    assert {n.id for n in g.nodes} == {aid(w, "b:svc"), aid(w, "d:svc")}
    g = build_graph(w.s, req(seeds=[w.ids["b:svc"]], direction="both",
                             filters=GraphFilters(confidences=["inferred"])))
    assert {e.target for e in g.edges} == {aid(w, "c:svc")}
    g = build_graph(w.s, req(seeds=[w.ids["a:svc"]],
                             filters=GraphFilters(resolution_statuses=["resolved"])))
    assert g.stats.unresolved == 0


def test_max_nodes_truncation(w):
    g = build_graph(w.s, req(seeds=[w.ids["b:svc"]], direction="incoming", max_nodes=2))
    assert g.truncated and len(g.nodes) == 2
    assert all(e.source in {n.id for n in g.nodes} for e in g.edges)


def test_package_level_aggregation_and_confidence(w):
    g = build_graph(w.s, req(level="package", seeds=["A"], depth=3))
    ids = {n.id for n in g.nodes}
    assert {"pkg:A", "pkg:B", "pkg:C"} <= ids and "pkg:D" not in ids
    e = {x.id: x for x in g.edges}
    ab = e["pkg:A->pkg:B:references"]
    assert ab.count == 2 and ab.confidence == "server_reported"
    bc = e["pkg:B->pkg:C:references"]
    assert bc.confidence == "inferred"  # never upgraded
    assert e["pkg:C->pkg:A:references"]
    assert g.stats.unresolved == 1


def test_package_confidence_weakest_wins_and_error_propagates(w):
    w.dep("a:svc", "b:svc", rel="invokes", conf="server_reported")
    w.dep("a:other", "b:svc", rel="invokes", conf="inferred", method="inferred", status="error")
    g = build_graph(w.s, req(level="package", seeds=["A"]))
    e = {x.id: x for x in g.edges}["pkg:A->pkg:B:invokes"]
    assert e.confidence == "inferred" and e.has_error and e.count == 2
    assert e.resolution_status == "error"
    assert set(e.discovery_methods) == {"server_reported", "inferred"}


def test_package_incoming_and_filters(w):
    g = build_graph(w.s, req(level="package", seeds=["B"], direction="incoming"))
    assert {n.id for n in g.nodes} == {"pkg:B", "pkg:A", "pkg:D"}
    g = build_graph(w.s, req(level="package", seeds=["B"], direction="incoming",
                             filters=GraphFilters(packages=["D"])))
    assert {n.id for n in g.nodes} == {"pkg:B", "pkg:D"}


def test_expand_packages(w):
    g = build_graph(w.s, req(level="package", seeds=["A"], expand_packages=["B"]))
    ids = {n.id for n in g.nodes}
    assert {"pkg:A", "pkg:B", aid(w, "b:svc")} <= ids
    nodes = {n.id: n for n in g.nodes}
    assert nodes["pkg:B"].expanded and nodes["pkg:A"].expandable
    assert "pkg:A->" + aid(w, "b:svc") + ":references" in {e.id for e in g.edges}
    assert "pkg:A->pkg:B:references" not in {e.id for e in g.edges}
    assert len(ids) == len(g.nodes)


def test_package_coverage_on_nodes(w):
    w.s.query(Asset).get(w.ids["a:other"]).references_error = "boom"
    w.s.flush()
    g = build_graph(w.s, req(level="package", seeds=["A"]))
    assert {n.id: n for n in g.nodes}["pkg:A"].coverage == 0.5


def test_coverage_with_errors(w):
    w.s.query(Asset).get(w.ids["a:svc"]).dependents_error = "x"
    w.s.flush()
    cov = coverage_by_package(w.s, "i1")
    assert cov["A"] == {"assets_total": 2, "assets_with_dependency_errors": 1, "ratio": 0.5}
    assert cov["B"]["ratio"] == 1.0
    assert coverage_by_package(w.s, "i1", ["B"]).keys() == {"B"}


def test_impact_analysis(w):
    r = impact_analysis(w.s, [w.ids["c:svc"]], max_depth=5)
    assert [(lv.depth, set(lv.asset_ids)) for lv in r.levels] == [
        (1, {w.ids["b:svc"]}),
        (2, {w.ids["a:svc"], w.ids["d:svc"], w.ids["a:other"]}),
    ]
    all_ids = {i for lv in r.levels for i in lv.asset_ids}
    assert w.ids["c:svc"] not in all_ids  # seed excluded despite cycle
    assert {a.id for a in r.assets} == all_ids and not r.truncated
    r = impact_analysis(w.s, [w.ids["c:svc"]], max_depth=1)
    assert len(r.levels) == 1 and r.truncated
    r = impact_analysis(w.s, [w.ids["c:svc"]], max_nodes=2)
    assert r.truncated and len(r.assets) == 2


def test_resolver_inversion_dedupe_unresolved(w):
    s = w.s
    w.asset("E", "e:svc")
    w.asset("F", "f:svc")
    refs = [
        RawRef("e:svc", "E", "f:svc", other_type="flowService"),
        RawRef("f:svc", "F", "e:svc", kind="dependents"),  # inverse of the above
        RawRef("e:svc", "E", "nope:x"),
        RawRef("e:svc", "E", "c:svc", discovery_method="inferred"),
        RawRef("zzz", "E", "f:svc"),  # unknown owner
    ]
    res = resolve_references(s, "i1", refs)
    assert len(res.skipped) == 1
    by = {(d.source_asset_id, d.target_asset_id, d.target_ref): d for d in res.dependencies}
    ef = by[(w.ids["e:svc"], w.ids["f:svc"], None)]
    assert ef.confidence == "server_reported" and len(res.dependencies) == 3
    un = by[(w.ids["e:svc"], None, "nope:x")]
    assert un.confidence == "unresolved" and un.resolution_status == "unresolved"
    assert by[(w.ids["e:svc"], w.ids["c:svc"], None)].confidence == "inferred"
    # cross-package resolution + persistence idempotent
    assert store_dependencies(s, "i1", res.dependencies) == 3
    assert store_dependencies(s, "i1", res.dependencies) == 0
    assert store_dependencies(s, "i1", res.dependencies, replace_source_packages=["E"]) == 3


def test_resolver_ambiguous_target_is_unresolved(w):
    for pkg, name in [("X", "dup:svc"), ("Y", "dup:svc"), ("Z", "z:main")]:
        w.asset(pkg, name)
    res = resolve_references(w.s, "i1", [RawRef("z:main", "Z", "dup:svc", other_package="X"),
                                         RawRef("z:main", "Z", "dup:svc")])
    kinds = sorted(d.resolution_status for d in res.dependencies)
    assert kinds == ["resolved", "unresolved"]
    un = [d for d in res.dependencies if d.resolution_status == "unresolved"][0]
    assert len(un.evidence["ambiguous_candidates"]) == 2


def test_api_endpoints(sf, w):
    w.s.commit()
    app = FastAPI()
    app.state.session_factory = sf
    app.include_router(router)
    c = TestClient(app)
    a = w.ids["a:svc"]
    r = c.get(f"/api/dependencies/assets/{a}/outgoing?depth=2").json()
    assert not r["truncated"] and len(r["items"]) >= 3
    assert {"id", "source_asset_id", "target_ref", "confidence"} <= r["items"][0].keys()
    r = c.get(f"/api/dependencies/assets/{w.ids['b:svc']}/incoming").json()
    assert {i["source_asset_id"] for i in r["items"]} == {a, w.ids["d:svc"], w.ids["a:other"]}
    assert c.get("/api/dependencies/assets/nope/outgoing").status_code == 404
    r = c.get("/api/dependencies/unresolved?instance_id=i1&package=A").json()
    assert r["total"] == 1 and r["items"][0]["target_ref"] == "ghost:svc"
    g = c.post("/api/dependencies/graph", json={
        "instance_id": "i1", "level": "package", "seeds": ["A"], "depth": 2}).json()
    assert g["stats"]["nodes"] == len(g["nodes"]) and "truncated" in g
    r = c.post("/api/dependencies/graph", json={
        "instance_id": "i1", "level": "package", "seeds": ["A"], "direction": "both",
        "expand_related": [{"anchor": "A", "package": "B", "direction": "outgoing"}]})
    assert r.status_code == 200, r.text
    assert any(n["kind"] == "asset" and n["related"] for n in r.json()["nodes"])
    assert c.post("/api/dependencies/graph", json={"instance_id": "i1", "expand_related": [
        {"anchor": "A", "package": "B", "direction": "sideways"}]}).status_code == 422
    assert c.post("/api/dependencies/graph", json={"instance_id": "zz", "seeds": []}
                  ).status_code == 404
    assert c.post("/api/dependencies/graph", json={"instance_id": "i1", "depth": 11}
                  ).status_code == 422
    r = c.post("/api/dependencies/impact", json={"asset_ids": [w.ids["c:svc"]]}).json()
    assert r["levels"][0]["depth"] == 1 and r["assets"][0]["id"] == w.ids["b:svc"]


def test_package_level_groups_unresolved_references(w):
    """Many distinct unresolved targets under one name prefix become ONE box with a summed edge count."""
    for i in range(5):
        w.dep("a:svc", f"pub.string:fn{i}", conf="unresolved", method="static", status="unresolved")
    w.dep("a:svc", "wm.tools:x", conf="unresolved", method="static", status="unresolved")
    g = build_graph(w.s, req(level="package", seeds=["A"], depth=1))
    un = {n.label: n for n in g.nodes if n.kind == "unresolved"}
    assert {"pub.* (unresolved)", "wm.* (unresolved)", "ghost.* (unresolved)"} <= set(un)
    assert sum(1 for n in g.nodes if n.label == "pub.* (unresolved)") == 1
    pub_edges = [e for e in g.edges if e.target == un["pub.* (unresolved)"].id]
    assert sum(e.count for e in pub_edges) == 5
    # entity level is unchanged: one node per distinct unresolved target
    ge = build_graph(w.s, req(seeds=[w.ids["a:svc"]]))
    assert sum(1 for n in ge.nodes if n.kind == "unresolved") >= 6


def test_hide_intra_package_edges(w):
    w.dep("a:svc", "a:other")  # same package A
    w.s.commit()
    seed = [w.ids["a:svc"]]
    shown = build_graph(w.s, req(seeds=seed))
    assert aid(w, "a:other") in {n.id for n in shown.nodes}
    hidden = build_graph(w.s, req(seeds=seed, filters=GraphFilters(hide_intra_package=True)))
    ids = {n.id for n in hidden.nodes}
    assert aid(w, "a:other") not in ids
    assert aid(w, "b:svc") in ids and unresolved_node_id("ghost:svc") in ids  # cross-package and unresolved stay


def _related_world(w):
    # Ref (reference package) -> Dep: r1 invokes d1, r2 uses d1, r1 invokes d2; d3 is never used by Ref
    for n in ("r1", "r2"):
        w.asset("Ref", f"ref:{n}")
    for n in ("d1", "d2", "d3"):
        w.asset("Dep", f"dep:{n}")
    w.asset("Other", "oth:o1")
    w.dep("ref:r1", "dep:d1", rel="invokes")
    w.dep("ref:r2", "dep:d1", rel="uses_document")
    w.dep("ref:r1", "dep:d2", rel="invokes")
    w.dep("oth:o1", "dep:d3")  # unrelated to the reference
    w.dep("dep:d3", "ref:r2")  # Dep -> Ref (incoming for Ref)
    w.s.commit()


def test_related_expansion_outgoing_shows_only_related_entities_with_hover_info(w):
    _related_world(w)
    base = dict(level="package", seeds=["Ref"], direction="both")
    plain = build_graph(w.s, req(**base))
    assert {e.id for e in plain.edges} >= {"pkg:Ref->pkg:Dep:invokes"}
    g = build_graph(w.s, req(**base, expand_related=[
        {"anchor": "Ref", "package": "Dep", "direction": "outgoing"}]))
    assets = {n.label: n for n in g.nodes if n.kind == "asset"}
    assert set(assets) == {"d1", "d2"}  # d3 is not related to Ref via an outgoing edge
    d1 = assets["d1"]
    assert {(r.label, r.relationship_type, r.direction, r.package) for r in d1.related} == {
        ("r1", "invokes", "used_by", "Ref"), ("r2", "uses_document", "used_by", "Ref")}
    ids = {e.id for e in g.edges}
    assert f"pkg:Ref->asset:{w.ids['dep:d1']}:invokes" in ids and f"pkg:Ref->asset:{w.ids['dep:d2']}:invokes" in ids
    assert not any(i.startswith("pkg:Ref->pkg:Dep:") for i in ids)  # replaced by the entity edges
    pk = {n.package: n for n in g.nodes if n.kind == "package"}
    assert pk["Dep"].related_open and pk["Ref"].related_open
    # the incoming package edge Dep -> Ref (d3 -> r2) is untouched
    assert any(i.startswith("pkg:Dep->pkg:Ref:") for i in ids)


def test_related_expansion_incoming(w):
    _related_world(w)
    g = build_graph(w.s, req(level="package", seeds=["Ref"], direction="both", expand_related=[
        {"anchor": "Ref", "package": "Dep", "direction": "incoming"}]))
    assets = [n for n in g.nodes if n.kind == "asset"]
    assert [n.label for n in assets] == ["d3"]
    assert assets[0].related[0].direction == "uses" and assets[0].related[0].label == "r2"
    assert f"asset:{w.ids['dep:d3']}->pkg:Ref:references" in {e.id for e in g.edges}
    assert any(e.id.startswith("pkg:Ref->pkg:Dep:") for e in g.edges)  # outgoing package edge still drawn


def test_related_expansion_respects_hide_intra_and_removed(w):
    _related_world(w)
    w.s.query(Asset).filter(Asset.id == w.ids["dep:d2"]).update({"removed_at": datetime_now()})
    w.s.commit()
    g = build_graph(w.s, req(level="package", seeds=["Ref"], direction="both", expand_related=[
        {"anchor": "Ref", "package": "Dep", "direction": "outgoing"}]))
    assert {n.label for n in g.nodes if n.kind == "asset"} == {"d1"}


def datetime_now():
    from app.database.models import utcnow
    return utcnow()


@pytest.mark.parametrize("level", ["entity", "package"])
@pytest.mark.parametrize("chunk", [500, 1])
def test_edge_counts_not_doubled_at_depth_with_both(w, monkeypatch, level, chunk):
    monkeypatch.setattr("app.dependencies.graph_builder.CHUNK", chunk)
    seeds = [w.ids["a:svc"]] if level == "entity" else ["A"]

    def counts(depth):
        g = build_graph(w.s, req(level=level, seeds=seeds, direction="both", depth=depth))
        return {e.id: e.count for e in g.edges}

    shallow, deep = counts(1), counts(3)
    assert shallow
    assert {k: deep[k] for k in shallow} == shallow
    # nothing in the fixture has two rows between the same pair, except A->B at package level
    a_to_b = "pkg:A->pkg:B:references" if level == "package" else None
    assert all(n == (2 if k == a_to_b else 1) for k, n in deep.items()), deep


@pytest.mark.parametrize("direction", ["outgoing", "incoming"])
@pytest.mark.parametrize("expanded", [["Dep"], ["Ref", "Dep"]])
def test_expand_and_expand_related_do_not_count_an_edge_twice(w, direction, expanded):
    _related_world(w)
    base = dict(level="package", seeds=["Ref"], direction="both", expand_packages=expanded)

    def counts(**kw):
        return {e.id: e.count for e in build_graph(w.s, req(**base, **kw)).edges}

    plain = counts()
    both = counts(expand_related=[{"anchor": "Ref", "package": "Dep", "direction": direction}])
    assert {k: both.get(k) for k in plain} == plain  # nothing doubled, nothing dropped
