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
        return httpx.Response(404, text="nope " + SECRET)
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
    assert probes["swagger"]["status"] == 404
    assert probes["list_packages"]["json_shape"] == {"list_len": 2, "first_item": "str"}
    assert probes["list_packages_expand"]["json_shape"]["packages"]["list_len"] == 1
    assert "error" in probes["list_asset_types"] and probes["list_asset_types"]["elapsed_ms"] >= 0
