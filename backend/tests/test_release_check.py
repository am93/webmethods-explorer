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

    def asset(self, name, package, tickets=(), removed=False, status="ok", ref_error=None):
        a = Asset(instance_id=self.iid, package_name=package, qualified_name=f"x:{name}", namespace_path="x",
                  name=name, asset_type="flow", removed_at=utcnow() if removed else None,
                  extraction_status=status, references_error=ref_error)
        self.s.add(a)
        self.s.flush()
        for t in tickets:
            self.s.add(AssetTicket(asset_id=a.id, instance_id=self.iid, ticket=t))
        self.ids[name], self.pkg[name] = a.id, package
        return a.id

    def dep(self, src, tgt, rel="invokes", ref="missing:svc", pkg=None, evidence=None):
        """src uses tgt; tgt=None -> unresolved reference."""
        self.s.add(Dependency(
            instance_id=self.iid, source_asset_id=self.ids[src],
            target_asset_id=self.ids[tgt] if tgt else None, source_package=self.pkg[src],
            target_package=self.pkg[tgt] if tgt else pkg, target_ref=None if tgt else ref, evidence=evidence,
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
        pool_ids = [a["id"] for a in assets if a["qualified_name"].startswith("p:")]
        rows = [dict(instance_id=iid, source_asset_id=a, target_asset_id=b, source_package=sp, target_package=tp,
                     relationship_type="invokes", discovery_method="static", evidence_source="x",
                     confidence="high", resolution_status="resolved") for a, b, sp, tp in deps]
        # filler: pool -> pool rows (never read: they do not touch the new ticket)
        rows += [dict(instance_id=iid, source_asset_id=pool_ids[(7 * i) % n],
                      target_asset_id=pool_ids[(13 * i + 1) % n], source_package="X",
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
    sm = body["summary"]
    # n -> p and p -> n per pair: one finding each, the tie goes to depends_on
    assert {k: sm[k] for k in KINDS} == {**dict.fromkeys(KINDS, 0), "depends_on_pool_entity": n}
    assert (sm["total"], sm["new_ticket_packages"], sm["conflicting_pool_packages"]) == (n, 50, 50)
    assert len(body["findings"]) == n and body["truncated"] is False


def _seed_cross_chunk(client):
    iid = _instance(client)
    sd = Seed(client, iid)
    for i in range(7):
        sd.asset(f"n{i}", f"N{i % 3}", ["NEW-1"])
    sd.asset("nb", "PA", ["NEW-1", "REL-1"])     # new + pool entity: shared_entity
    sd.asset("p1", "PA", ["REL-1"])
    sd.asset("p2", "PB", ["REL-2"])
    sd.asset("pa_plain", "PA")
    sd.asset("pb_plain", "PB")
    sd.asset("p_gone", "PB", ["REL-2"], removed=True)
    sd.dep("n0", "n6")      # new <-> new, different chunks, no pool entity: nothing
    sd.dep("n6", "n0")
    sd.dep("n1", "nb")      # new -> new pool entity (other chunk): depends_on_pool_entity
    sd.dep("nb", "n5")      # new pool entity -> new (other chunk): used_by_pool_entity
    sd.dep("n2", "p1")      # depends_on_pool_entity
    sd.dep("p2", "n3")      # used_by_pool_entity
    sd.dep("n4", "pa_plain")  # depends_on_pool_package
    sd.dep("pb_plain", "n6")  # used_by_pool_package
    sd.dep("p_gone", "n0")    # removed pool entity as source: nothing
    sd.dep("n0", None)
    sd.dep("n6", None)
    sd.dep("nb", None)
    sd.done()
    _pool(client, iid, ["REL-1", "REL-2"])
    return iid


def test_small_chunks_give_the_same_exact_result(client, monkeypatch):
    iid = _seed_cross_chunk(client)
    default = _check(client, iid, "NEW-1")
    monkeypatch.setattr(svc, "CHUNK", 2)
    small = _check(client, iid, "NEW-1")
    assert small == default
    assert _pairs(small) == {
        ("shared_entity", "x:nb", None),
        ("depends_on_pool_entity", "x:n1", "x:nb"),
        ("used_by_pool_entity", "x:n5", "x:nb"),
        ("depends_on_pool_entity", "x:n2", "x:p1"),
        ("used_by_pool_entity", "x:n3", "x:p2"),
        ("depends_on_pool_package", "x:n4", "x:pa_plain"),
        ("used_by_pool_package", "x:n6", "x:pb_plain"),
    }
    sm = small["summary"]
    assert {k: sm[k] for k in KINDS} == {
        "shared_entity": 1, "depends_on_pool_entity": 2, "used_by_pool_entity": 2,
        "depends_on_pool_package": 1, "used_by_pool_package": 1, "shared_package": 0}
    assert (sm["total"], sm["new_ticket_entities"], sm["new_ticket_packages"],
            sm["conflicting_pool_packages"]) == (7, 8, 4, 2)
    assert small["warnings"] == ["3 unresolved references of the new ticket were not checked"]
    assert len(small["findings"]) == 7


def test_removed_pool_entity_using_a_new_entity_gives_nothing(client):
    iid = _instance(client)
    sd = Seed(client, iid)
    sd.asset("n1", "NA", ["NEW-1"])
    sd.asset("p_gone", "PB", ["REL-1"], removed=True)
    sd.asset("p1", "PC", ["REL-1"])
    sd.dep("p_gone", "n1")
    sd.done()
    _pool(client, iid, ["REL-1"])
    body = _check(client, iid, "NEW-1")
    assert body["findings"] == [] and body["summary"]["total"] == 0


def test_more_than_one_chunk_of_new_entities(client):
    iid = _instance(client)
    n = 501
    nids = [new_id() for _ in range(n)]
    pid = new_id()
    with client.app.state.session_factory() as s:
        s.execute(insert(Asset), [dict(id=i, instance_id=iid, package_name="NA", qualified_name=f"n:{k}",
                                       namespace_path="n", name=f"n{k}", asset_type="flow")
                                  for k, i in enumerate(nids)]
                  + [dict(id=pid, instance_id=iid, package_name="PB", qualified_name="p:1",
                          namespace_path="p", name="p1", asset_type="flow")])
        s.execute(insert(AssetTicket), [dict(asset_id=i, instance_id=iid, ticket="NEW-1") for i in nids]
                  + [dict(asset_id=pid, instance_id=iid, ticket="REL-1")])
        common = dict(instance_id=iid, relationship_type="invokes", discovery_method="static",
                      evidence_source="x", confidence="high")
        s.execute(insert(Dependency),
                  [dict(source_asset_id=i, target_asset_id=pid, source_package="NA", target_package="PB",
                        resolution_status="resolved", **common) for i in nids]
                  + [dict(source_asset_id=nids[k], target_asset_id=nids[(k + 250) % n], source_package="NA",
                          target_package="NA", resolution_status="resolved", **common) for k in range(n)]
                  + [dict(source_asset_id=i, target_asset_id=None, source_package="NA", target_package=None,
                          target_ref="missing", resolution_status="unresolved", **common) for i in nids])
        s.commit()
    _pool(client, iid, ["REL-1"])
    body = _check(client, iid, "NEW-1")
    assert body["summary"]["depends_on_pool_entity"] == n
    assert body["summary"]["total"] == n
    assert body["warnings"] == [f"{n} unresolved references of the new ticket were not checked"]
    assert body["graph"]["edges"] == [
        {"source": "pkg:NA", "target": "pkg:PB", "kind": "depends_on_pool_entity", "count": n}]


def test_warns_about_entities_that_were_not_analysed(client):
    iid, other = _instance(client), _instance(client, "B")
    sd = Seed(client, iid)
    sd.asset("java", "NA", ["NEW-1"], ref_error="calls made from inside its code are not analysed")
    sd.asset("both", "PA", ["NEW-1", "REL-1"], status="error", ref_error="x")  # new side, counted once
    sd.asset("kept", "PB", ["REL-1", "REL-2"], status="error")  # unreadable node.ndf keeps references_error None
    sd.asset("part", "PB", ["REL-1"], status="partial")
    sd.asset("gone", "PB", ["REL-1"], removed=True, status="error")
    sd.asset("bystander", "PB", status="error")  # no ticket: not an entity of the new ticket or the pool
    sd.done()
    sd2 = Seed(client, other)
    sd2.asset("foreign", "PB", ["REL-1"], status="error")
    sd2.done()
    _pool(client, iid, ["REL-1", "REL-2"])
    assert _check(client, iid, "NEW-1")["warnings"] == [
        "not fully analysed, so calls may be missing: 2 entities of the new ticket, 2 of the pool"]


def test_warns_about_unresolved_references_to_the_new_ticket(client):
    iid, other = _instance(client), _instance(client, "B")
    sd = Seed(client, iid)
    sd.asset("target", "NA", ["NEW-1"])
    sd.asset("target2", "NA", ["NEW-1"])
    sd.asset("caller", "PA", ["REL-1"])
    sd.asset("plain", "ZZ")
    sd.asset("gone", "PA", removed=True)
    sd.dep("caller", None, ref="x:target", pkg="OldPackage")
    sd.dep("plain", None, ref="x:target", evidence={"ambiguous_candidates": ["a", "b"]})
    sd.dep("gone", None, ref="x:target")
    sd.dep("target2", None, ref="x:target")  # already counted as the new ticket's own unresolved reference
    sd.dep("caller", None)  # points elsewhere
    sd.done()
    sd2 = Seed(client, other)
    sd2.asset("foreign", "PA")
    sd2.dep("foreign", None, ref="x:target")
    sd2.done()
    _pool(client, iid, ["REL-1"])
    body = _check(client, iid, "NEW-1")
    assert body["summary"]["total"] == 0
    assert body["warnings"] == [
        "1 unresolved references of the new ticket were not checked",
        "2 unresolved or ambiguous references to the new ticket's entities were not checked"]


@pytest.mark.parametrize("outgoing", [True, False])
def test_unreadable_other_end_is_a_warning_not_a_green_result(client, outgoing):
    iid = _instance(client)
    sd = Seed(client, iid)
    sd.asset("n1", "NA", ["NEW-1"])
    sd.asset("p1", "PB", ["REL-1"])
    sd.asset("broken", "PD", status="error")  # e.g. moved here and its node.ndf is unreadable: no tickets known
    sd.asset("partial", "PD", status="partial")  # only "error" loses tickets
    for other in ("broken", "partial"):
        sd.dep("n1", other) if outgoing else sd.dep(other, "n1")
    sd.done()
    _pool(client, iid, ["REL-1"])
    body = _check(client, iid, "NEW-1")
    assert body["findings"] == []
    assert body["warnings"] == ["1 entities linked to the new ticket could not be read, so their tickets are unknown"]
