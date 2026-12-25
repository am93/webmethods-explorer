"""Local-folder source: synthetic package tree in the shape of real IS 11.1 files (invented names)."""
from __future__ import annotations

import textwrap
from pathlib import Path

import pytest
from sqlalchemy import select

from app.database.database import create_db_engine, make_session_factory, run_migrations
from app.database.models import Asset, Dependency, IntegrationServerInstance
from app.scanner.folder_source import FolderInventorySource, survey
from app.scanner.inventory_source import SourceError
from app.services.scan_service import ScanManager, default_source_factory

HDR = '<?xml version="1.0" encoding="UTF-8"?>\n'


def w(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(HDR + textwrap.dedent(text).lstrip(), encoding="utf-8")


def manifest(enabled="yes", version="1.0") -> str:
    return f"""
    <Values version="2.0">
      <value name="enabled">{enabled}</value>
      <value name="system_package">no</value>
      <value name="version">{version}</value>
      <null name="startup_services"/>
      <null name="requires"/>
      <null name="listACL"/>
    </Values>"""


def folder_node(ns: str) -> str:
    return f"""
    <Values version="2.0">
      <value name="node_type">interface</value>
      <value name="node_subtype">unknown</value>
      <value name="node_nsName">{ns}</value>
      <value name="is_public">false</value>
    </Values>"""


def flow_node(rec_ref: str | None = None) -> str:
    sig = (
        f'<value name="field_type">recref</value><value name="rec_ref">{rec_ref}</value>' if rec_ref else ""
    )
    return f"""
    <Values version="2.0">
      <value name="svc_type">flow</value>
      <value name="svc_subtype">default</value>
      <value name="svc_sigtype">java 3.5</value>
      <record name="svc_sig" javaclass="com.wm.util.Values">
        <record name="sig_in" javaclass="com.wm.util.Values">
          <value name="node_type">record</value>
          <array name="rec_fields" type="record" depth="1">
            <record javaclass="com.wm.util.Values">{sig}</record>
          </array>
        </record>
      </record>
    </Values>"""


def flow_xml(*services: str) -> str:
    inv = "".join(
        f'<INVOKE TIMEOUT="" SERVICE="{s}" VALIDATE-IN="$none" VALIDATE-OUT="$none"><COMMENT>x</COMMENT>'
        f"<!-- nodes --><MAP MODE=\"INPUT\"/></INVOKE>"
        for s in services
    )
    return f'<FLOW VERSION="3.0" CLEANUP="true"><COMMENT></COMMENT><SEQUENCE EXIT-ON="FAILURE" FORM="TRY">{inv}</SEQUENCE></FLOW>'


@pytest.fixture
def packages(tmp_path) -> Path:
    root = tmp_path / "Packages"
    a = root / "AcmeOrders"
    w(a / "manifest.v3", manifest())
    w(a / "ns/acme/node.idf", folder_node("acme"))
    w(a / "ns/acme/orders/node.idf", folder_node("acme.orders"))
    svc = a / "ns/acme/orders/processOrder"
    w(svc / "node.ndf", flow_node(rec_ref="acme.orders.docs:Order"))
    w(svc / "flow.xml", flow_xml("acme.core.util:log", "pub.string:concat", "acme.orders.validate"))
    (svc / "flow.xml.bak").write_text("<broken", encoding="utf-8")  # ignored
    w(a / "ns/acme/orders/validate/node.ndf", flow_node())
    w(a / "ns/acme/orders/validate/flow.xml", flow_xml())
    w(a / "ns/acme/orders/docs/Order/node.ndf", """
        <Values version="2.0"><value name="node_type">record</value><value name="node_subtype">unknown</value>
        <value name="is_public">true</value></Values>""")
    w(a / "ns/acme/orders/jsvc/node.ndf", """
        <Values version="2.0"><value name="svc_type">java</value><value name="svc_subtype">default</value></Values>""")
    w(a / "ns/acme/orders/brokenNode/node.ndf", "<Values><value name='x'>")  # malformed
    c = root / "AcmeCore"
    w(c / "manifest.v3", manifest(enabled="no", version="2.3"))
    w(c / "ns/acme/core/util/log/node.ndf", flow_node())
    w(c / "ns/acme/core/util/log/flow.xml", flow_xml())
    (root / "notAPackage").mkdir()
    return root


async def test_packages_from_manifest(packages):
    async with FolderInventorySource(packages) as src:
        pk = {p.name: p for p in await src.list_packages()}
    assert set(pk) == {"AcmeOrders", "AcmeCore"}  # 'notAPackage' has no manifest.v3
    assert pk["AcmeOrders"].version == "1.0" and pk["AcmeOrders"].enabled is True
    assert pk["AcmeCore"].version == "2.3" and pk["AcmeCore"].enabled is False


async def test_assets_names_types_and_static_dependencies(packages):
    src = FolderInventorySource(packages)
    await src.list_packages()
    by = {a.qualified_name: a for a in await src.list_package_assets("AcmeOrders")}
    # asset directories only; folder nodes (node.idf) are not assets; .bak ignored
    assert set(by) == {
        "acme.orders:processOrder", "acme.orders:validate", "acme.orders.docs:Order",
        "acme.orders:jsvc", "acme.orders:brokenNode",
    }
    flow = by["acme.orders:processOrder"]
    assert flow.asset_type == "flow" and flow.subtype == "default" and flow.visibility is None  # not stated in the file -> not invented
    refs = {(e.qualified_name, e.relationship_type) for e in flow.references}
    assert refs == {
        ("acme.core.util:log", "invokes"), ("pub.string:concat", "invokes"),
        ("acme.orders.docs:Order", "uses_document"),
    }  # 'acme.orders.validate' has no ':' -> not a qualified reference, ignored
    assert flow.references_error is None and flow.extraction_status == "ok"
    doc = by["acme.orders.docs:Order"]
    assert doc.asset_type == "record" and doc.visibility == "public" and doc.references == []
    java = by["acme.orders:jsvc"]
    assert java.asset_type == "java" and "not analysed" in java.references_error  # honest gap, never "no deps"
    bad = by["acme.orders:brokenNode"]
    assert bad.extraction_status == "error" and "not well-formed" in bad.extraction_error


async def test_missing_flow_xml_is_flagged_and_dtd_is_rejected(packages, tmp_path):
    a = packages / "AcmeOrders/ns/acme/orders"
    (a / "validate/flow.xml").unlink()
    w(a / "evil/node.ndf", """<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><Values version="2.0">
        <value name="svc_type">flow</value></Values>""")
    src = FolderInventorySource(packages)
    await src.list_packages()
    by = {x.qualified_name: x for x in await src.list_package_assets("AcmeOrders")}
    assert "flow.xml is missing" in by["acme.orders:validate"].references_error
    assert by["acme.orders:evil"].extraction_status == "error"
    assert "DOCTYPE" in by["acme.orders:evil"].extraction_error


async def test_single_package_folder_and_bad_paths(packages, tmp_path):
    pk = await FolderInventorySource(packages / "AcmeCore").list_packages()
    assert [p.name for p in pk] == ["AcmeCore"]
    with pytest.raises(SourceError, match="does not exist"):
        await FolderInventorySource(tmp_path / "nope").list_packages()
    with pytest.raises(SourceError, match="no packages found"):
        await FolderInventorySource(packages / "notAPackage").list_packages()


def test_survey_has_structure_but_no_names(packages):
    s = survey(packages)
    assert s["counts"]["packages"] == 2 and s["file_names"]["node.ndf"] >= 5
    assert s["svc_types"]["flow"] >= 3 and s["node_types"]["record"] >= 1
    assert s["flow_element_attributes"]["INVOKE@SERVICE"] == 3 and s["counts"]["flow_service_attr"] == 3
    blob = str(s)
    assert "processOrder" not in blob and "AcmeOrders" not in blob  # names never leave


async def test_full_scan_end_to_end_with_static_edges(packages, tmp_path):
    engine = create_db_engine(tmp_path / "t.db")
    run_migrations(engine)
    sf = make_session_factory(engine)
    with sf() as s, s.begin():
        i = IntegrationServerInstance(name="F", host="local", port=1, username="-",
                                      scan_config={"source": "folder", "folder_path": str(packages)})
        s.add(i)
        s.flush()
        iid = i.id

    class _App:
        class state:  # noqa: N801
            credential_store = None

    mgr = ScanManager(sf, default_source_factory(_App()), backoff_s=0)
    sid = await mgr.start(iid, "full", None)
    await mgr.wait(sid)
    for _ in range(2):  # second run: unchanged content must not duplicate edges
        with sf() as s:
            assets = {a.qualified_name: a for a in s.scalars(select(Asset).where(Asset.instance_id == iid))}
            deps = list(s.scalars(select(Dependency).where(Dependency.instance_id == iid)))
        assert "acme.orders:processOrder" in assets and "acme.core.util:log" in assets
        by_target = {(d.target_ref or next(a.qualified_name for a in assets.values() if a.id == d.target_asset_id),
                      d.relationship_type): d for d in deps}
        log = by_target[("acme.core.util:log", "invokes")]
        assert log.resolution_status == "resolved" and log.discovery_method == "static"
        assert log.evidence_source == "local_folder" and log.confidence == "static"
        ext = by_target[("pub.string:concat", "invokes")]  # built-in not in the folder
        assert ext.resolution_status == "unresolved" and ext.target_asset_id is None
        assert by_target[("acme.orders.docs:Order", "uses_document")].resolution_status == "resolved"
        assert len(deps) == 3
        sid = await mgr.start(iid, "full", None)
        await mgr.wait(sid)
    engine.dispose()


def test_folder_instance_api_validation_test_and_survey(client, packages):
    base = {"name": "Local", "host": "local-folder", "port": 1, "protocol": "http", "username": "-",
            "verify_tls": True, "timeout_s": 30}
    r = client.post("/api/instances", json={**base, "scan_config": {"source": "folder"}})
    assert r.status_code == 422  # folder_path is required
    r = client.post("/api/instances", json={**base, "scan_config": {"source": "folder", "folder_path": str(packages)}})
    assert r.status_code == 201
    iid = r.json()["id"]
    t = client.post(f"/api/instances/{iid}/test").json()
    assert t["ok"] is True and "2 packages found" in t["steps"][0]["detail"]
    d = client.post(f"/api/instances/{iid}/diagnostics").json()
    assert d["kind"] == "folder_survey" and d["survey"]["counts"]["packages"] == 2
    # a missing folder is refused when saving (create and update)
    r = client.post("/api/instances", json={**base, "name": "Bad",
                    "scan_config": {"source": "folder", "folder_path": str(packages / "missing")}})
    assert r.status_code == 422 and "not found" in r.json()["detail"]
    r = client.put(f"/api/instances/{iid}", json={**base, "scan_config": {"source": "folder", "folder_path": "relative/x"}})
    assert r.status_code == 422
    # the folder can disappear later: the connection test reports it
    import shutil
    shutil.rmtree(packages)
    t2 = client.post(f"/api/instances/{iid}/test").json()
    assert t2["ok"] is False and "does not exist" in t2["steps"][0]["detail"]


REAL_SHAPE_NDF = """
<Values version="2.0">
  <value name="svc_type">flow</value>
  <value name="svc_subtype">default</value>
  <value name="svc_sigtype">java 3.5</value>
  <record name="svc_sig" javaclass="com.wm.util.Values">
    <record name="sig_in" javaclass="com.wm.util.Values">
      <value name="node_type">record</value>
      <value name="is_public">false</value>
      <array name="rec_fields" type="record" depth="1">
        <record javaclass="com.wm.util.Values">
          <value name="node_type">record</value>
          <record name="node_hints" javaclass="com.wm.util.Values">
            <value name="field_largerEditor">false</value>
          </record>
          <value name="field_name">requestHeader</value>
          <value name="field_type">recref</value>
          <value name="is_global">false</value>
          <value name="rec_closed">true</value>
          <value name="modifiable">true</value>
          <value name="rec_ref">acme.api.common.v001.doc:headerRequest</value>
        </record>
      </array>
      <value name="modifiable">true</value>
    </record>
    <record name="sig_out" javaclass="com.wm.util.Values">
      <array name="rec_fields" type="record" depth="1">
        <record javaclass="com.wm.util.Values">
          <value name="field_name">responseHeader</value>
          <value name="field_type">recref</value>
          <value name="rec_ref">acme.api.common.v001.doc:headerResponse</value>
        </record>
        <record javaclass="com.wm.util.Values">
          <value name="field_name">again</value>
          <value name="field_type">recref</value>
          <value name="rec_ref">acme.api.common.v001.doc:headerRequest</value>
        </record>
      </array>
    </record>
  </record>
  <value name="node_comment">Documentation:
&lt;link&gt;

History:
yyyy-mm-dd: User: x: Updated to spec v 1.0
</value>
  <value name="stateless">yes</value>
  <record name="circuitbreakersettings" javaclass="com.wm.util.Values">
    <value name="enabled">false</value>
    <value name="serviceToInvoke">acme.fallback:handle</value>
  </record>
  <array name="allowedHTTPMethods" type="value" depth="1"><value>GET</value><value>POST</value></array>
  <null name="originURI"/>
  <value name="is_public">false</value>
</Values>"""


async def test_real_node_ndf_shape_signature_document_refs(tmp_path):
    pkg = tmp_path / "P"
    w(pkg / "manifest.v3", manifest())
    w(pkg / "ns/acme/api/svc/node.ndf", REAL_SHAPE_NDF)
    w(pkg / "ns/acme/api/svc/flow.xml", flow_xml())
    src = FolderInventorySource(pkg)
    await src.list_packages()
    (a,) = await src.list_package_assets("P")
    assert a.qualified_name == "acme.api:svc" and a.asset_type == "flow" and a.visibility == "private"
    # sig_in + sig_out refs, de-duplicated; nested is_public of sig_in/sig_out is not the asset's
    assert sorted((e.qualified_name, e.relationship_type) for e in a.references) == [
        ("acme.api.common.v001.doc:headerRequest", "uses_document"),
        ("acme.api.common.v001.doc:headerResponse", "uses_document"),
        ("acme.fallback:handle", "invokes"),
    ]
    assert a.description and a.description.startswith("Documentation:") and "<link>" in a.description
    assert a.references_error is None and a.extraction_status == "ok"


async def _scan_setup(tmp_path, folder: Path, **cfg):
    engine = create_db_engine(tmp_path / "t.db")
    run_migrations(engine)
    sf = make_session_factory(engine)
    with sf() as s, s.begin():
        i = IntegrationServerInstance(name="F", host="local", port=1, username="-",
                                      scan_config={"source": "folder", "folder_path": str(folder), **cfg})
        s.add(i)
        s.flush()
        iid = i.id

    class _App:
        class state:  # noqa: N801
            credential_store = None

    mgr = ScanManager(sf, default_source_factory(_App()), backoff_s=0)

    async def scan(kind="full"):
        await mgr.wait(await mgr.start(iid, kind, None))
        with sf() as s:
            rows = list(s.scalars(select(Asset).where(Asset.instance_id == iid)))
            deps = {(d.source_asset_id, d.target_asset_id, d.target_ref, d.relationship_type)
                    for d in s.scalars(select(Dependency).where(Dependency.instance_id == iid))}
        return {(a.qualified_name, a.asset_type): a for a in rows}, deps

    return engine, scan


@pytest.mark.parametrize("kind", ["full", "incremental"])
async def test_unreadable_node_keeps_known_asset(packages, tmp_path, kind):
    node = packages / "AcmeOrders/ns/acme/orders/processOrder/node.ndf"
    good = node.read_bytes()
    engine, scan = await _scan_setup(tmp_path, packages)
    before, deps = await scan()
    key = ("acme.orders:processOrder", "flow")
    # never seen readable: stays an 'unknown' asset
    assert before[("acme.orders:brokenNode", "unknown")].extraction_status == "error"

    node.write_text("<Values><value name='x'>", encoding="utf-8")
    after, deps_broken = await scan(kind)
    assert ("acme.orders:processOrder", "unknown") not in after
    a = after[key]
    assert a.removed_at is None and a.extraction_status == "error" and a.extraction_error
    assert (a.id, a.raw, a.checksum) == (before[key].id, before[key].raw, before[key].checksum)
    assert deps_broken == deps

    node.write_bytes(good)
    restored, deps_restored = await scan(kind)
    a = restored[key]
    assert a.removed_at is None and a.extraction_status == "ok" and a.extraction_error is None
    assert deps_restored == deps
    engine.dispose()


async def test_unreadable_node_keeps_code_analysis_edges(packages, tmp_path):
    node = packages / "AcmeOrders/ns/acme/orders/adapterSvc/node.ndf"
    w(node, """<Values version="2.0"><value name="svc_type">AdapterService</value>
        <value name="target">acme.core.util:log</value></Values>""")
    engine, scan = await _scan_setup(tmp_path, packages, analyze_code=True)

    def edges_of_adapter(rows, deps):
        aid = next(a.id for (qn, _), a in rows.items() if qn == "acme.orders:adapterSvc")
        return {d for d in deps if d[0] == aid}

    before = edges_of_adapter(*await scan())
    assert before
    node.write_text("<Values", encoding="utf-8")
    assert edges_of_adapter(*await scan()) == before
    engine.dispose()
