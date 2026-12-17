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

    cfg = ISConnectorConfig(host="h", port=1, protocol="http", username="u", password=SecretStr("p"), max_retries=0)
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
