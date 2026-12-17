import csv
import io
import json
import xml.etree.ElementTree as ET

import pytest
from _mount import make_client

from app.database.models import Asset, Dependency, IntegrationServerInstance, Package, Scan


@pytest.fixture
def client(paths, tmp_path):
    with make_client(paths, tmp_path) as c:
        yield c


@pytest.fixture
def data(client):
    sf = client.app.state.session_factory
    with sf() as s:
        a = IntegrationServerInstance(name="Prod One", host="a", port=1, username="u")
        b = IntegrationServerInstance(name="B", host="b", port=1, username="u")
        s.add_all([a, b])
        s.flush()
        s.add(Package(instance_id=a.id, name="=cmd|' /C calc'!A0", version="1"))
        s.add(Package(instance_id=b.id, name="PkgB"))
        x = Asset(instance_id=a.id, package_name="P", qualified_name="ns:x", namespace_path="ns",
                  name="x", asset_type="flow", description='has "quotes", comma\nnewline',
                  tags=["t1"])
        y = Asset(instance_id=a.id, package_name="P", qualified_name="ns:y", namespace_path="ns",
                  name="@y", asset_type="flow")
        z = Asset(instance_id=b.id, package_name="Q", qualified_name="ns:z", namespace_path="ns",
                  name="z", asset_type="flow")
        s.add_all([x, y, z])
        s.flush()
        kw = dict(discovery_method="static", evidence_source="e", confidence="static")
        s.add(Dependency(instance_id=a.id, source_asset_id=x.id, target_asset_id=y.id,
                         source_package="P", target_package="P", resolution_status="resolved", **kw))
        s.add(Dependency(instance_id=a.id, source_asset_id=x.id, target_asset_id=None,
                         source_package="P", target_ref="+missing<&>", resolution_status="unresolved",
                         **kw))
        s.add(Scan(instance_id=a.id, kind="full", status="succeeded"))
        s.commit()
        return {"a": a.id, "b": b.id, "x": x.id, "y": y.id}


def parse_csv(text):
    assert text.startswith("﻿")
    return list(csv.DictReader(io.StringIO(text[1:])))


def test_csv_formula_injection_and_escaping(client, data):
    r = client.get("/api/export/packages.csv")
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/csv")
    names = {row["name"] for row in parse_csv(r.text)}
    assert "'=cmd|' /C calc'!A0" in names and "PkgB" in names
    rows = parse_csv(client.get("/api/export/assets.csv").text)
    by = {r["qualified_name"]: r for r in rows}
    assert by["ns:y"]["name"] == "'@y"
    assert by["ns:x"]["description"] == 'has "quotes", comma\nnewline'
    assert json.loads(by["ns:x"]["tags"]) == ["t1"]


def test_instance_filter_and_disposition(client, data):
    r = client.get("/api/export/assets.csv", params={"instance_id": data["b"]})
    assert [x["name"] for x in parse_csv(r.text)] == ["z"]
    cd = client.get("/api/export/assets.json", params={"instance_id": data["a"]}).headers[
        "content-disposition"]
    assert cd.startswith('attachment; filename="assets-Prod_One-') and cd.endswith('.json"')
    assert client.get("/api/export/assets.csv", params={"instance_id": "nope"}).status_code == 404


def test_json_valid_and_unresolved(client, data):
    items = client.get("/api/export/dependencies.json").json()
    assert len(items) == 2
    un = client.get("/api/export/unresolved.json").json()
    assert [u["target_ref"] for u in un] == ["+missing<&>"]
    assert client.get("/api/export/scans.json").json()[0]["kind"] == "full"
    assert client.get("/api/export/scans.csv").status_code == 200
    assert client.get("/api/export/unresolved.csv").text.count("'+missing") == 1


def test_empty_exports(client):
    assert client.get("/api/export/assets.json").json() == []
    assert parse_csv(client.get("/api/export/assets.csv").text) == []


def test_unknown_export(client):
    assert client.get("/api/export/secrets.csv").status_code == 404
    assert client.get("/api/export/assets.xml").status_code == 404


def test_paging_beyond_one_page(client, data, monkeypatch):
    from app.services import export_service

    monkeypatch.setattr(export_service, "PAGE", 1)
    assert len(client.get("/api/export/assets.json").json()) == 3


def graph_body(data):
    return {"instance_id": data["a"], "level": "entity", "seeds": [data["x"]],
            "direction": "outgoing", "depth": 1}


def test_graph_json(client, data):
    r = client.post("/api/export/graph?format=json", json=graph_body(data))
    assert r.status_code == 200 and "attachment" in r.headers["content-disposition"]
    g = r.json()
    assert g["stats"]["nodes"] == 3 and g["stats"]["unresolved"] == 1


def test_graph_graphml_valid_and_escaped(client, data):
    r = client.post("/api/export/graph?format=graphml", json=graph_body(data))
    assert r.status_code == 200 and r.headers["content-disposition"].endswith('.graphml"')
    root = ET.fromstring(r.content)
    ns = {"g": "http://graphml.graphdrawing.org/xmlns"}
    assert len(root.findall(".//g:node", ns)) == 3 and len(root.findall(".//g:edge", ns)) == 2
    labels = [d.text for d in root.findall(".//g:data[@key='n_label']", ns)]
    assert "+missing<&>" in labels
    assert client.post("/api/export/graph?format=xml", json=graph_body(data)).status_code == 422


def test_graph_unknown_instance(client, data):
    body = graph_body(data) | {"instance_id": "nope"}
    assert client.post("/api/export/graph", json=body).status_code == 404


def test_graphml_strips_invalid_xml_chars():
    from app.dependencies.schemas import GraphNode, GraphResponse, GraphStats
    from app.services.export_service import graph_to_graphml

    g = GraphResponse(nodes=[GraphNode(id="pkg:a\x00b", kind="package", label="l\x01<\"&'>")],
                      edges=[], truncated=False, stats=GraphStats(nodes=1, edges=0, unresolved=0))
    root = ET.fromstring(graph_to_graphml(g))
    assert root.find(".//{*}data[@key='n_label']").text == "l<\"&'>"
