import httpx
from fastapi.testclient import TestClient

from app.main import create_app
from app.scanner.is_connector import ISConnector
from app.services.credentials import InMemoryCredentialStore

SECRET = "hunter2-secret"


def handler(request: httpx.Request) -> httpx.Response:
    p = request.url.path
    if p == "/admin/package":
        if request.url.params.get("expand"):
            return httpx.Response(200, json={"packages": [{"name": "Acme", "enabled": True}]},
                                  headers={"x-echo": SECRET, "content-type": "application/json"})
        return httpx.Response(200, json=["Acme", "Other"], headers={"Set-Cookie": "JSESSIONID=abc"})
    if p == "/admin/swagger/integrationServer":
        return httpx.Response(200, json={
            "paths": {
                "/admin/package/{packageName}/asset": {"post": {
                    "summary": "Get package assets",
                    "parameters": [{"name": "packageName", "in": "path", "required": True, "type": "string"}],
                    "responses": {"200": {"description": "ok"}}}},
                "/admin/unrelated": {"get": {}},
            },
            "definitions": {"AssetFilter": {"type": "object"}, "Other": {}},
        })
    if p == "/admin/assettype":
        return httpx.Response(200, json=["flow", "java"])
    if p == "/admin/asset" and request.url.params.get("package"):
        return httpx.Response(500, text="Category or Type must be provided boom " + SECRET)
    if p == "/admin/package/Acme/asset" and request.method == "POST":
        return httpx.Response(400, text="filter required")
    raise httpx.ConnectError("boom " + SECRET)


def test_diagnostics_reports_shapes_and_never_leaks(paths, tmp_path):
    app = create_app(paths, static=tmp_path / "x")
    app.state.connector_factory = lambda cfg: ISConnector(cfg, transport=httpx.MockTransport(handler))
    app.state.credential_store = InMemoryCredentialStore()
    with TestClient(app) as c:
        body = {"name": "d", "protocol": "http", "host": "h", "port": 1, "username": "u",
                "verify_tls": True, "timeout_s": 5, "scan_config": {}, "password": SECRET}
        r = c.post("/api/instances", json=body)
        assert r.status_code in (200, 201), r.text
        out = c.post(f"/api/instances/{r.json()['id']}/diagnostics")
    assert out.status_code == 200, out.text
    text = out.text
    assert SECRET not in text
    assert "JSESSIONID" not in text  # cookies are never echoed
    probes = {p["probe"]: p for p in out.json()["probes"]}
    sw = probes["swagger"]["swagger_summary"]
    assert "/admin/package/{packageName}/asset" in sw["paths"] and "/admin/unrelated" not in sw["paths"]
    assert sw["paths"]["/admin/package/{packageName}/asset"]["post"]["parameters"][0]["name"] == "packageName"
    assert "AssetFilter" in sw["schemas"] and "Other" not in sw["schemas"]
    # follow-up probes use a real package name taken from the listing; server error text is captured
    assert probes["package_assets_post_empty_body"]["status"] == 400
    assert probes["package_assets_post_empty_body"]["request_json"] == {}
    cand = probes["assets_by_type_and_package"]
    assert cand["params"] == {"type": "flow", "package": "Acme"} and cand["status"] == 500
    assert "Category or Type must be provided" in cand["body_preview"] and SECRET not in cand["body_preview"]
    assert "assets_by_category" in probes
    assert probes["list_packages"]["json_shape"] == {"list_len": 2, "first_item": "str"}
    assert probes["list_packages_expand"]["json_shape"]["packages"]["list_len"] == 1
    assert probes["list_asset_types"]["status"] == 200 and probes["list_asset_types"]["elapsed_ms"] >= 0
    assert "error" in probes["assets_by_category"]  # unhandled path -> transport error is recorded


async def test_http_error_message_includes_scrubbed_server_text():
    import pytest
    from pydantic import SecretStr

    from app.scanner.is_connector import ISConnectorConfig, ISHTTPError

    def h(request: httpx.Request) -> httpx.Response:
        return httpx.Response(400, text=f"Invalid filter\n  for user pw={SECRET}")

    cfg = ISConnectorConfig(host="h", port=1, protocol="http", username="u", password=SecretStr(SECRET),
                            max_retries=0)
    async with ISConnector(cfg, transport=httpx.MockTransport(h)) as conn:
        with pytest.raises(ISHTTPError) as ei:
            await conn.list_assets({"package": "X"})
    msg = str(ei.value)
    assert "HTTP 400" in msg and "Invalid filter for user" in msg and SECRET not in msg
