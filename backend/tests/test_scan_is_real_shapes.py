"""Request/response shapes observed on a real Integration Server 11.1 (names are synthetic)."""
import json

import httpx
from pydantic import SecretStr

from app.scanner.is_connector import ISConnector, ISConnectorConfig
from app.scanner.is_source import ISInventorySource

PACKAGE_ASSETS = {"assets": [
    {"name": "acme.orders.docs:Order", "type": "NON_PUBLISHABLE_DOCUMENT_TYPE_ASSET", "displayName": "Order",
     "category": "DOCTYPE", "visible": "private", "favorite": False, "deprecated": False, "since": None, "tag": [],
     "references": [], "dependents": ["acme.orders.flows:processOrder"]},
    {"name": "acme.orders.flows:processOrder", "type": "Flow Service", "displayName": "processOrder",
     "category": "SERVICE", "visible": "public", "favorite": False, "deprecated": True, "since": "1.2", "tag": ["core"],
     "references": ["acme.orders.docs:Order", "acme.core.flows:getCustomer"], "dependents": [],
     "referencesError": None, "dependentsError": "could not compute dependents"},
]}


def make_source(seen):
    def handler(req: httpx.Request) -> httpx.Response:
        seen.append((req.method, req.url.path, req.content.decode() or None))
        if req.method == "GET" and req.url.path == "/admin/package":
            return httpx.Response(200, json={"packages": [{"name": "AcmeOrders", "url": "/admin/package/AcmeOrders/"}]})
        if req.method == "POST" and req.url.path == "/admin/package/AcmeOrders/asset":
            return httpx.Response(201, json=PACKAGE_ASSETS)
        return httpx.Response(404)

    cfg = ISConnectorConfig(host="h", port=1, protocol="http", username="u", password=SecretStr("p"), max_retries=0, min_interval_s=0)
    return ISInventorySource(cfg, connector=ISConnector(cfg, transport=httpx.MockTransport(handler)))


async def test_packages_and_assets_with_dependencies_from_real_shapes():
    seen: list = []
    async with make_source(seen) as src:
        pkgs = await src.list_packages()
        assets = await src.list_package_assets("AcmeOrders")
    assert [p.name for p in pkgs] == ["AcmeOrders"]
    # asset listing is the documented POST with includeDependency, never the GET /admin/asset guess
    method, path, body = seen[-1]
    assert (method, path) == ("POST", "/admin/package/AcmeOrders/asset")
    assert json.loads(body) == {"includeDependency": True}
    assert not any(p == "/admin/asset" for _, p, _ in seen)

    doc, flow = assets
    assert doc.qualified_name == "acme.orders.docs:Order" and doc.visibility == "private"
    assert [e.qualified_name for e in doc.dependents] == ["acme.orders.flows:processOrder"]
    assert flow.deprecated is True and flow.tags == ["core"] and flow.visibility == "public"
    assert [e.qualified_name for e in flow.references] == ["acme.orders.docs:Order", "acme.core.flows:getCustomer"]
    assert flow.dependents_error == "could not compute dependents" and flow.references_error is None
    assert flow.source == {"category": "SERVICE", "since": "1.2", "favorite": False}


def test_real_type_strings_normalise_and_keep_the_exact_flavour_as_subtype():
    from app.scanner.asset_scanner import prepare_asset
    from app.scanner.inventory_source import RawAsset

    ra = RawAsset(qualified_name="a:b", asset_type="NON_PUBLISHABLE_DOCUMENT_TYPE_ASSET")
    prepare_asset(ra, "P")
    assert ra.asset_type == "document" and ra.subtype == "NON_PUBLISHABLE_DOCUMENT_TYPE_ASSET"
    fl = RawAsset(qualified_name="a:c", asset_type="Flow Service")
    prepare_asset(fl, "P")
    assert fl.asset_type == "flow"


# ---- big packages: one request fails -> read in chunks per asset type -------------------------
BASE = {"assets": [
    {"name": "p.a:flow1", "type": "Flow Service", "displayName": "flow1", "category": "SERVICE", "tag": []},
    {"name": "p.a:flow2", "type": "Flow Service", "displayName": "flow2", "category": "SERVICE", "tag": []},
    {"name": "p.a:Doc", "type": "Document Type", "displayName": "Doc", "category": "DOCTYPE", "tag": []},
]}


def chunk_source(seen, fail_types=(), single_fails=True):
    def handler(req: httpx.Request) -> httpx.Response:
        body = json.loads(req.content or b"{}")
        seen.append(body)
        wants_deps = body.get("includeDependency")
        types = body.get("assetType")
        if wants_deps and not types and single_fails:
            raise httpx.ReadTimeout("slow")
        if not wants_deps:
            return httpx.Response(201, json=BASE)
        t = types[0] if types else None
        if t in fail_types:
            raise httpx.ReadTimeout("slow")
        items = [dict(a, references=[f"x:{t}"], dependents=[]) for a in BASE["assets"] if a["type"] == t]
        return httpx.Response(201, json={"assets": items})

    cfg = ISConnectorConfig(host="h", port=1, protocol="http", username="u", password=SecretStr("p"), max_retries=3,
                            min_interval_s=0, timeout_cooldown_s=0, breaker_cooldown_s=0)
    return ISInventorySource(cfg, connector=ISConnector(cfg, transport=httpx.MockTransport(handler)), asset_timeout_s=5)


async def test_timeout_falls_back_to_chunks_and_merges_dependencies():
    seen: list = []
    src = chunk_source(seen)
    async with src:
        assets = await src.list_package_assets("P")
    by = {a.qualified_name: a for a in assets}
    assert [a.asset_type for a in assets] == ["Flow Service", "Flow Service", "Document Type"]
    assert [e.qualified_name for e in by["p.a:flow1"].references] == ["x:Flow Service"]
    assert [e.qualified_name for e in by["p.a:Doc"].references] == ["x:Document Type"]
    assert all(a.references_error is None for a in assets)
    # 1 failed all-in-one request, 1 plain listing, then one request per distinct type (not per asset)
    assert len(seen) == 1 + 1 + 2 and {"includeDependency": True} == seen[0]
    assert {"assetType": ["Flow Service"], "includeDependency": True} in seen
    assert any("in chunks" in w for w in src.drain_warnings())


async def test_a_failing_type_chunk_marks_only_its_assets_with_an_error():
    src = chunk_source([], fail_types=("Document Type",))
    async with src:
        assets = await src.list_package_assets("P")
    by = {a.qualified_name: a for a in assets}
    assert by["p.a:Doc"].references_error and "Document Type" in by["p.a:Doc"].references_error
    assert by["p.a:Doc"].dependents_error
    assert by["p.a:flow1"].references_error is None and by["p.a:flow1"].references  # unaffected


async def test_chunk_mode_never_raises_instead_of_chunking():
    import pytest

    from app.scanner.inventory_source import SourceError

    src = chunk_source([])
    src._chunk_mode = "never"
    async with src:
        with pytest.raises(SourceError):
            await src.list_package_assets("P")
