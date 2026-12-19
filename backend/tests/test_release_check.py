"""Release check: does a new ticket touch the packages/entities of the pool of reference tickets?"""
import time

import pytest
from sqlalchemy import insert

from app.database.models import Asset, AssetTicket, Dependency, new_id, utcnow
from app.services import release_check as svc

KINDS = ["shared_entity", "depends_on_pool_entity", "used_by_pool_entity",
         "depends_on_pool_package", "used_by_pool_package", "shared_package"]


def _instance(client, name="A"):
    folder = client.app.state.paths.data
    r = client.post("/api/instances",
                    json={"name": name, "scan_config": {"source": "folder", "folder_path": str(folder)}})
    assert r.status_code in (200, 201), r.text
    return r.json()["id"]


class Seed:
    def __init__(self, client, iid):
        self.s = client.app.state.session_factory()
        self.iid = iid
        self.ids: dict[str, str] = {}
        self.pkg: dict[str, str] = {}

    def asset(self, name, package, tickets=(), removed=False):
        a = Asset(instance_id=self.iid, package_name=package, qualified_name=f"x:{name}", namespace_path="x",
                  name=name, asset_type="flow", removed_at=utcnow() if removed else None)
        self.s.add(a)
        self.s.flush()
        for t in tickets:
            self.s.add(AssetTicket(asset_id=a.id, instance_id=self.iid, ticket=t))
        self.ids[name], self.pkg[name] = a.id, package
        return a.id

    def dep(self, src, tgt, rel="invokes"):
        """src uses tgt; tgt=None -> unresolved reference."""
        self.s.add(Dependency(
            instance_id=self.iid, source_asset_id=self.ids[src],
            target_asset_id=self.ids[tgt] if tgt else None, source_package=self.pkg[src],
            target_package=self.pkg[tgt] if tgt else None, target_ref=None if tgt else "missing:svc",
            relationship_type=rel, discovery_method="static", evidence_source="flow.xml",
            confidence="high", resolution_status="resolved" if tgt else "unresolved"))

    def done(self):
        self.s.commit()
        self.s.close()


def _pool(client, iid, tickets):
    assert client.put(f"/api/instances/{iid}/ticket-pool", json={"tickets": tickets}).status_code == 200


def _check(client, iid, ticket):
    r = client.get(f"/api/instances/{iid}/release-check", params={"ticket": ticket})
    assert r.status_code == 200, r.text
    return r.json()


def _pairs(body):
    return {(f["kind"], f["entity"]["qualified_name"], (f["other"] or {}).get("qualified_name"))
            for f in body["findings"]}


def test_each_kind_and_finding_shape(client):
    iid = _instance(client)
    sd = Seed(client, iid)
    sd.asset("both", "PA", ["NEW-1", "REL-1"])             # shared_entity
    sd.asset("n_uses", "NA", ["NEW-1"])                    # depends_on_pool_entity -> p_ent
    sd.asset("p_ent", "PB", ["REL-2"])
    sd.asset("p_user", "PC", ["REL-1"])                    # used_by_pool_entity: p_user -> n_used
    sd.asset("n_used", "NB", ["NEW-1"])
    sd.asset("n_pkg_dep", "NC", ["NEW-1"])                 # depends_on_pool_package -> pb_plain
    sd.asset("pb_plain", "PB")
    sd.asset("pc_plain", "PC")                             # used_by_pool_package: pc_plain -> n_pkg_used
    sd.asset("n_pkg_used", "ND", ["NEW-1"])
    sd.asset("n_same_pkg", "PA", ["NEW-1", "OTHER-9"])     # shared_package (PA is a pool package)
    sd.asset("n_alone", "NE", ["NEW-1"])                   # nothing
    sd.dep("n_uses", "p_ent", "invokes")
    sd.dep("p_user", "n_used", "references")
    sd.dep("n_pkg_dep", "pb_plain")
    sd.dep("pc_plain", "n_pkg_used")
    sd.done()
    _pool(client, iid, ["REL-1", "REL-2"])
    body = _check(client, iid, " new-1 ")
    assert body["ticket"] == "NEW-1"
    assert body["pool"] == ["REL-1", "REL-2"]
    assert body["warnings"] == [] and body["truncated"] is False
    assert _pairs(body) == {
        ("shared_entity", "x:both", None),
        ("depends_on_pool_entity", "x:n_uses", "x:p_ent"),
        ("used_by_pool_entity", "x:n_used", "x:p_user"),
        ("depends_on_pool_package", "x:n_pkg_dep", "x:pb_plain"),
        ("used_by_pool_package", "x:n_pkg_used", "x:pc_plain"),
        ("shared_package", "x:n_same_pkg", None),
    }
    # sorted by severity, then package, then names
    assert [f["kind"] for f in body["findings"]] == [
        "shared_entity", "depends_on_pool_entity", "used_by_pool_entity",
        "depends_on_pool_package", "used_by_pool_package", "shared_package"]
    assert [f["severity"] for f in body["findings"]] == [1, 2, 2, 3, 3, 4]
    by = {f["kind"]: f for f in body["findings"]}
    f = by["depends_on_pool_entity"]
    assert f["package"] == "NA" and f["direction"] == "uses" and f["relationship_type"] == "invokes"
    assert f["entity"] == {"id": sd.ids["n_uses"], "qualified_name": "x:n_uses", "type": "flow",
                           "package": "NA", "tickets": ["NEW-1"]}
    assert f["other"] == {"id": sd.ids["p_ent"], "qualified_name": "x:p_ent", "package": "PB",
                          "tickets": ["REL-2"]}
    assert f["pool_tickets"] == ["REL-2"]
    f = by["used_by_pool_entity"]
    assert f["direction"] == "used_by" and f["relationship_type"] == "references"
    assert f["pool_tickets"] == ["REL-1"]
    assert by["depends_on_pool_package"]["pool_tickets"] == ["REL-2"]  # tickets of the pool package PB
    assert by["used_by_pool_package"]["pool_tickets"] == ["REL-1"]
    f = by["shared_entity"]
    assert f["other"] is None and f["direction"] is None and f["relationship_type"] is None
    assert f["pool_tickets"] == ["REL-1"] and f["entity"]["tickets"] == ["NEW-1", "REL-1"]
    f = by["shared_package"]
    assert f["other"] is None and f["pool_tickets"] == ["REL-1"]
    assert f["entity"]["tickets"] == ["NEW-1", "OTHER-9"]
    sm = body["summary"]
    assert {k: sm[k] for k in KINDS} == dict.fromkeys(KINDS, 1)
    assert sm["total"] == 6
    assert sm["new_ticket_entities"] == 7
    assert sm["new_ticket_packages"] == 6  # PA NA NB NC ND NE
    assert sm["conflicting_pool_packages"] == 3  # PA PB PC


def test_graph_nodes_and_edges(client):
    iid = _instance(client)
    sd = Seed(client, iid)
    sd.asset("n1", "NA", ["NEW-1"])
    sd.asset("n2", "NA", ["NEW-1"])
    sd.asset("p1", "PB", ["REL-1"])
    sd.asset("p2", "PB", ["REL-2"])
    sd.asset("q1", "PC", ["REL-1"])                       # used_by: q1 -> n1
    sd.asset("dim", "PD", ["REL-2"])                       # pool package without findings
    sd.asset("n_alone", "NZ", ["NEW-1"])                   # new package not on any finding: no node
    sd.asset("shared", "PE", ["NEW-1", "REL-1"])           # shared_entity: highlight, no edge
    sd.dep("n1", "p1")
    sd.dep("n2", "p2")
    sd.dep("q1", "n1")
    sd.done()
    _pool(client, iid, ["REL-1", "REL-2"])
    g = _check(client, iid, "NEW-1")["graph"]
    nodes = {n["id"]: n for n in g["nodes"]}
    assert set(nodes) == {"pkg:PB", "pkg:PC", "pkg:PD", "pkg:PE", "pkg:NA"}
    assert nodes["pkg:PD"] == {"id": "pkg:PD", "package": "PD", "role": "pool", "state": "dimmed",
                               "pool_tickets": ["REL-2"], "new_entity_count": 0, "finding_count": 0}
    assert nodes["pkg:PB"]["state"] == "match" and nodes["pkg:PB"]["role"] == "pool"
    assert nodes["pkg:PB"]["pool_tickets"] == ["REL-1", "REL-2"] and nodes["pkg:PB"]["finding_count"] == 2
    assert nodes["pkg:PE"]["state"] == "match" and nodes["pkg:PE"]["new_entity_count"] == 1
    assert nodes["pkg:PE"]["pool_tickets"] == ["REL-1"]
    assert nodes["pkg:NA"] == {"id": "pkg:NA", "package": "NA", "role": "new", "state": "new",
                               "pool_tickets": [], "new_entity_count": 2, "finding_count": 3}
    edges = {(e["source"], e["target"], e["kind"]): e["count"] for e in g["edges"]}
    assert edges == {("pkg:NA", "pkg:PB", "depends_on_pool_entity"): 2,
                     ("pkg:PC", "pkg:NA", "used_by_pool_entity"): 1}


def test_pool_package_with_new_ticket_entities_is_a_pool_node(client):
    iid = _instance(client)
    sd = Seed(client, iid)
    sd.asset("n1", "PA", ["NEW-1"])
    sd.asset("p1", "PA", ["REL-1"])
    sd.asset("p2", "PB", ["REL-1"])
    sd.dep("n1", "p2")
    sd.dep("n1", "p1")  # same package: listed, but no self-loop edge
    sd.done()
    _pool(client, iid, ["REL-1"])
    body = _check(client, iid, "NEW-1")
    nodes = {n["id"]: n for n in body["graph"]["nodes"]}
    assert nodes["pkg:PA"]["role"] == "pool" and nodes["pkg:PA"]["state"] == "match"
    assert nodes["pkg:PA"]["new_entity_count"] == 1
    assert [(e["source"], e["target"]) for e in body["graph"]["edges"]] == [("pkg:PA", "pkg:PB")]
    # n1 has dependency findings: no extra shared_package finding
    assert {f["kind"] for f in body["findings"]} == {"depends_on_pool_entity"}
    assert len(body["findings"]) == 2


def test_strongest_kind_wins_per_pair(client):
    iid = _instance(client)
    sd = Seed(client, iid)
    sd.asset("n1", "NA", ["NEW-1"])
    sd.asset("p1", "PB", ["REL-1"])
    sd.dep("n1", "p1", "invokes")
    sd.dep("n1", "p1", "references")  # second row of the same pair
    sd.dep("p1", "n1")                # reverse direction: same pair, tie -> depends_on reported
    sd.done()
    _pool(client, iid, ["REL-1"])
    body = _check(client, iid, "NEW-1")
    assert [(f["kind"], f["relationship_type"]) for f in body["findings"]] == [
        ("depends_on_pool_entity", "invokes")]
    assert body["summary"]["total"] == 1


def test_entity_kind_beats_package_kind(client):
    iid = _instance(client)
    sd = Seed(client, iid)
    sd.asset("n1", "NA", ["NEW-1"])
    sd.asset("p1", "PB", ["REL-1"])
    sd.asset("plain", "PB")
    sd.asset("n_both", "PB", ["NEW-1", "REL-1"])  # shared_entity AND a dependency with p1
    sd.dep("n1", "p1")
    sd.dep("n1", "plain")
    sd.dep("n_both", "p1")
    sd.done()
    _pool(client, iid, ["REL-1"])
    assert _pairs(_check(client, iid, "NEW-1")) == {
        ("shared_entity", "x:n_both", None),
        ("depends_on_pool_entity", "x:n1", "x:p1"),
        ("depends_on_pool_package", "x:n1", "x:plain"),
        ("depends_on_pool_entity", "x:n_both", "x:p1"),
    }


def test_dependencies_between_new_ticket_entities(client):
    iid = _instance(client)
    sd = Seed(client, iid)
    sd.asset("a", "PA", ["NEW-1", "REL-1"])   # a carries both
    sd.asset("b", "NB", ["NEW-1"])
    sd.asset("c", "PA", ["NEW-1"])
    sd.dep("b", "a")   # b uses pool entity a -> depends_on_pool_entity, reported once
    sd.dep("a", "c")   # pool entity a uses c -> used_by_pool_entity
    sd.dep("b", "c")   # both new, c not a pool entity: internal to the new ticket, nothing
    sd.done()
    _pool(client, iid, ["REL-1"])
    assert _pairs(_check(client, iid, "NEW-1")) == {
        ("shared_entity", "x:a", None),
        ("depends_on_pool_entity", "x:b", "x:a"),
        ("used_by_pool_entity", "x:c", "x:a"),
    }


def test_new_ticket_in_pool_is_compared_against_the_rest(client):
    iid = _instance(client)
    sd = Seed(client, iid)
    sd.asset("n1", "NA", ["NEW-1"])
    sd.asset("n2", "PB", ["NEW-1"])
    sd.asset("p1", "PB", ["REL-1"])
    sd.done()
    _pool(client, iid, ["NEW-1", "REL-1"])
    body = _check(client, iid, "new-1")
    assert body["pool"] == ["REL-1"]
    assert "new ticket is part of the pool" in body["warnings"]
    assert _pairs(body) == {("shared_package", "x:n2", None)}
    # only itself in the pool -> also empty
    _pool(client, iid, ["NEW-1"])
    body = _check(client, iid, "NEW-1")
    assert body["warnings"] == ["new ticket is part of the pool", "the pool is empty"]
    assert body["findings"] == [] and body["pool"] == []


def test_removed_assets_are_ignored(client):
    iid = _instance(client)
    sd = Seed(client, iid)
    sd.asset("n1", "NA", ["NEW-1"])
    sd.asset("n_gone", "PB", ["NEW-1", "REL-1"], removed=True)
    sd.asset("p_gone", "PC", ["REL-1"], removed=True)    # PC is not a pool package
    sd.asset("pc_plain", "PC")
    sd.asset("p1", "PD", ["REL-1"])
    sd.asset("pd_gone", "PD", removed=True)
    sd.dep("n1", "p_gone")
    sd.dep("n1", "pc_plain")
    sd.dep("n1", "pd_gone")
    sd.dep("n_gone", "p1")
    sd.done()
    _pool(client, iid, ["REL-1"])
    body = _check(client, iid, "NEW-1")
    assert body["findings"] == []
    assert [n["id"] for n in body["graph"]["nodes"]] == ["pkg:PD"]
    assert body["summary"]["new_ticket_entities"] == 1


def test_unresolved_references_are_counted_in_a_warning(client):
    iid = _instance(client)
    sd = Seed(client, iid)
    sd.asset("n1", "NA", ["NEW-1"])
    sd.asset("p1", "PB", ["REL-1"])
    sd.dep("n1", None)
    sd.dep("n1", None)
    sd.dep("p1", None)  # not the new ticket's: not counted
    sd.done()
    _pool(client, iid, ["REL-1"])
    assert _check(client, iid, "NEW-1")["warnings"] == [
        "2 unresolved references of the new ticket were not checked"]


def test_empty_pool_and_unknown_ticket(client):
    iid = _instance(client)
    sd = Seed(client, iid)
    sd.asset("n1", "NA", ["NEW-1"])
    sd.asset("p1", "PB", ["REL-1"])
    sd.done()
    body = _check(client, iid, "NEW-1")
    assert body["warnings"] == ["the pool is empty"]
    assert body["findings"] == [] and body["graph"] == {"nodes": [], "edges": []}
    assert body["summary"]["total"] == 0 and body["summary"]["new_ticket_entities"] == 1
    _pool(client, iid, ["REL-1"])
    body = _check(client, iid, "NOPE-7")
    assert body["warnings"] == ["no assets carry NOPE-7"]
    assert body["findings"] == []
    assert [n["id"] for n in body["graph"]["nodes"]] == ["pkg:PB"]  # pool packages still shown (dimmed)
    assert body["graph"]["nodes"][0]["state"] == "dimmed"


def test_other_instance_is_not_looked_at(client):
    i1, i2 = _instance(client, "A"), _instance(client, "B")
    sd = Seed(client, i2)
    sd.asset("p1", "PB", ["REL-1"])
    sd.asset("n1", "PB", ["NEW-1"])
    sd.done()
    sd = Seed(client, i1)
    sd.asset("n1", "NA", ["NEW-1"])
    sd.done()
    _pool(client, i1, ["REL-1"])
    body = _check(client, i1, "NEW-1")
    assert body["findings"] == [] and body["graph"]["nodes"] == []


@pytest.mark.parametrize("bad", ["", "   ", "XYZ", "1-2", "XYZ-1234567890123",
                                 "XYZ-1' OR '1'='1", "x'; DROP TABLE asset; --", "a" * 5000])
def test_invalid_ticket_is_422(client, bad):
    iid = _instance(client)
    r = client.get(f"/api/instances/{iid}/release-check", params={"ticket": bad})
    assert r.status_code == 422
    assert client.get(f"/api/instances/{iid}/release-check").status_code == 422  # missing
    assert client.get(f"/api/instances/{iid}/ticket-pool").status_code == 200  # tables intact


def test_unknown_instance_is_404(client):
    assert client.get("/api/instances/nope/release-check", params={"ticket": "A-1"}).status_code == 404


def test_findings_cap_sets_truncated(client, monkeypatch):
    monkeypatch.setattr(svc, "MAX_FINDINGS", 3)
    iid = _instance(client)
    sd = Seed(client, iid)
    sd.asset("p1", "PB", ["REL-1"])
    sd.asset("s1", "PS", ["NEW-1", "REL-1"])
    for i in range(5):
        sd.asset(f"n{i}", "NA", ["NEW-1"])
        sd.dep(f"n{i}", "p1")
    sd.done()
    _pool(client, iid, ["REL-1"])
    body = _check(client, iid, "NEW-1")
    assert body["truncated"] is True
    assert len(body["findings"]) == 3
    assert body["findings"][0]["kind"] == "shared_entity"  # highest severity kept
    assert body["summary"]["total"] == 6  # summary and graph cover everything
    edges = {(e["source"], e["target"]): e["count"] for e in body["graph"]["edges"]}
    assert edges == {("pkg:NA", "pkg:PB"): 5}


def test_large_case_is_fast(client):
    iid = _instance(client)
    sf = client.app.state.session_factory
    n = 2500
    assets, tickets, deps = [], [], []
    for i in range(n):
        nid, pid = new_id(), new_id()
        assets.append(dict(id=nid, instance_id=iid, package_name=f"N{i % 50}", qualified_name=f"n:{i}",
                           namespace_path="n", name=f"n{i}", asset_type="flow"))
        assets.append(dict(id=pid, instance_id=iid, package_name=f"P{i % 50}", qualified_name=f"p:{i}",
                           namespace_path="p", name=f"p{i}", asset_type="flow"))
        tickets.append(dict(asset_id=nid, instance_id=iid, ticket="NEW-1"))
        tickets.append(dict(asset_id=pid, instance_id=iid, ticket=f"REL-{i % 10}"))
        deps.append((nid, pid, f"N{i % 50}", f"P{i % 50}"))
        deps.append((pid, nid, f"P{i % 50}", f"N{i % 50}"))
    with sf() as s:
        s.execute(insert(Asset), assets)
        s.execute(insert(AssetTicket), tickets)
        all_ids = [a["id"] for a in assets]
        rows = [dict(instance_id=iid, source_asset_id=a, target_asset_id=b, source_package=sp, target_package=tp,
                     relationship_type="invokes", discovery_method="static", evidence_source="x",
                     confidence="high", resolution_status="resolved") for a, b, sp, tp in deps]
        rows += [dict(instance_id=iid, source_asset_id=all_ids[(7 * i) % len(all_ids)],
                      target_asset_id=all_ids[(13 * i + 1) % len(all_ids)], source_package="X",
                      target_package="Y", relationship_type="references", discovery_method="static",
                      evidence_source="x", confidence="high", resolution_status="resolved")
                 for i in range(5000)]
        s.execute(insert(Dependency), rows)
        s.commit()
    _pool(client, iid, [f"REL-{i}" for i in range(10)])
    t0 = time.perf_counter()
    body = _check(client, iid, "NEW-1")
    elapsed = time.perf_counter() - t0
    assert elapsed < 3, elapsed
    assert body["summary"]["new_ticket_entities"] == n
    assert body["summary"]["depends_on_pool_entity"] >= n
    assert len(body["findings"]) <= svc.MAX_FINDINGS
