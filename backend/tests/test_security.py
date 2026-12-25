"""Security regression tests (see app/security.py and docs/SECURITY.md)."""
import json
import os
import sys
import time

import pytest
from sqlalchemy import select, text

from app.database.database import run_migrations
from app.database.models import Asset, AssetSnapshot, IntegrationServerInstance
from app.scanner import code_analysis as ca
from app.scanner import folder_source as fs
from app.security import REDACTED, is_network_path, sanitize_node_values, sanitize_raw

NOHDR = {"X-Requested-With": ""}


# --------------------------------------------------------------------------- request guards
def test_foreign_host_header_is_refused(client):
    assert client.get("/api/health").status_code == 200
    r = client.get("/api/instances", headers={"Host": "evil.example.com"})
    assert r.status_code == 400
    r = client.post("/api/instances", headers={"Host": "evil.example.com:8000"},
                    json={"name": "x", "scan_config": {}})
    assert r.status_code == 400
    assert client.get("/api/instances", headers={"Host": "localhost:8123"}).status_code == 200
    assert client.get("/api/instances", headers={"Host": "[::1]:8123"}).status_code == 200


def test_foreign_origin_is_refused(client):
    assert client.get("/api/instances", headers={"Origin": "http://evil.com"}).status_code == 403
    assert client.get("/api/instances", headers={"Origin": "null"}).status_code == 403
    assert client.get("/api/instances", headers={"Origin": "http://localhost:5173"}).status_code == 200


def test_state_changing_requests_need_the_custom_header(client):
    # a body-less cross-origin POST needs no preflight: this is what used to create backups for any web page
    assert client.post("/api/backup", headers=NOHDR).status_code == 403
    assert client.post("/api/backup").status_code == 200
    assert client.delete("/api/instances/x", headers=NOHDR).status_code == 403
    assert client.get("/api/backups", headers=NOHDR).status_code == 200  # reads need nothing


def test_response_headers_and_no_cdn_docs(client):
    r = client.get("/api/health")
    h = r.headers
    assert "frame-ancestors 'none'" in h["content-security-policy"] and "default-src 'self'" in h["content-security-policy"]
    assert h["x-frame-options"] == "DENY" and h["x-content-type-options"] == "nosniff"
    assert h["referrer-policy"] == "no-referrer"
    assert client.app.docs_url is None and client.app.redoc_url is None  # their pages load JS from a CDN


def test_csp_allows_only_the_hashed_inline_script(paths, tmp_path):
    from fastapi.testclient import TestClient

    from app.main import create_app

    static = tmp_path / "static"
    static.mkdir()
    (static / "index.html").write_text("<html><script>var a=1;</script><script src='/x.js'></script></html>")
    with TestClient(create_app(paths, static=static)) as c:
        csp = c.get("/").headers["content-security-policy"]
    assert csp.count("sha256-") == 1 and "unsafe-inline" not in csp.split("style-src")[0]


def test_unc_and_network_paths_are_refused(client, tmp_path):
    for p in ("\\\\attacker\\share", "//attacker/share", "\\\\?\\C:\\x", "\\/attacker/share", "/\\attacker\\share"):
        assert is_network_path(p)
        r = client.post("/api/instances", json={"name": "n", "scan_config": {"source": "folder", "folder_path": p}})
        assert r.status_code == 422 and "UNC" in r.json()["detail"]
    assert not is_network_path(str(tmp_path))


def test_remote_listening_needs_an_explicit_switch(monkeypatch, tmp_path, capsys):
    from app.portable import startup

    monkeypatch.setenv("WM_EXPLORER_HOST", "0.0.0.0")
    monkeypatch.setenv("WM_EXPLORER_HOME", str(tmp_path / "h"))
    assert startup.main() == 2
    assert "ALLOW_REMOTE" in capsys.readouterr().err


# --------------------------------------------------------------------------- stored values
def test_secret_looking_values_are_not_stored():
    out = sanitize_node_values({
        "svc_type": "java", "password": "hunter2", "dbPassword": "x", "api_key": "k", "IRTNODE_PROPERTY": "QUJD" * 9,
        "big": "x" * 5000, "node_comment": "hello",
    })
    assert out["svc_type"] == "java" and out["node_comment"] == "hello"
    assert out["password"] == out["dbPassword"] == out["api_key"] == REDACTED
    assert "QUJD" not in json.dumps(out) and "x" * 100 not in out["big"]
    assert sanitize_raw({"files": {"a": 1}}) == {"files": {"a": 1}}


async def test_scan_does_not_store_password_values(tmp_path):
    from test_folder_source import w

    from app.scanner.folder_source import FolderInventorySource

    root = tmp_path / "P"
    w(root / "Pkg" / "manifest.v3", '<Values version="2.0"><value name="name">Pkg</value></Values>')
    w(root / "Pkg" / "ns" / "a" / "conn" / "node.ndf",
      '<Values version="2.0"><value name="node_type">adapterConnection</value>'
      '<value name="password">hunter2</value><value name="IRTNODE_PROPERTY">QUJDREVGR0g=</value></Values>')
    async with FolderInventorySource(root) as src:
        assets = await src.list_package_assets("Pkg")
    assets = assets[0] if isinstance(assets, tuple) else assets
    dumped = json.dumps([a.raw for a in assets])
    assert assets and "hunter2" not in dumped and "QUJDREVGR0g=" not in dumped


def test_old_stored_values_are_redacted_on_read_and_scrubbed_by_the_migration(client):
    sf = client.app.state.session_factory
    with sf() as s:
        inst = IntegrationServerInstance(name="A", host="a", port=1, username="u")
        s.add(inst)
        s.flush()
        a = Asset(instance_id=inst.id, package_name="P", qualified_name="a:conn", namespace_path="a", name="conn",
                  asset_type="adapterConnection", raw={"node": {"password": "hunter2", "svc_type": "x"}})
        s.add(a)
        s.flush()
        s.add(AssetSnapshot(asset_id=a.id, scan_id=None, checksum="c", raw={"node": {"password": "hunter2"}}))
        aid = a.id
        s.commit()
    body = client.get(f"/api/assets/{aid}").json()
    assert body["raw"]["node"]["password"] == REDACTED and "hunter2" not in json.dumps(body)

    engine = client.app.state.engine
    with engine.begin() as c:
        c.execute(text("UPDATE alembic_version SET version_num = '0003'"))
    run_migrations(engine)  # 0004 rewrites the stored rows
    with sf() as s:
        assert "hunter2" not in json.dumps(s.scalar(select(Asset.raw).where(Asset.id == aid)))
        assert all("hunter2" not in json.dumps(r) for r in s.scalars(select(AssetSnapshot.raw)))


# --------------------------------------------------------------------------- hostile files
@pytest.mark.skipif(not hasattr(os, "mkfifo"), reason="POSIX only")
def test_code_analysis_never_blocks_on_a_fifo(tmp_path):
    fifo = tmp_path / "node.ndf"
    os.mkfifo(fifo)
    t = time.time()
    assert ca._read(fifo) is None
    assert time.time() - t < 2


def test_code_analysis_read_refuses_links_and_big_files(tmp_path, monkeypatch):
    real = tmp_path / "a.java"
    real.write_text("class A {}")
    assert ca._read(real) == "class A {}"
    if hasattr(os, "symlink") and sys.platform != "win32":
        link = tmp_path / "l.java"
        link.symlink_to(real)
        assert ca._read(link) is None
    monkeypatch.setattr(ca, "MAX_FILE_BYTES", 5)
    assert ca._read(real) is None


def test_deeply_nested_xml_is_refused_not_parsed():
    data = b"<a>" * 5000 + b"</a>" * 5000
    ld = fs._parse_loaded(data, "x", "node.ndf")
    assert ld.root is None and "nested deeper" in (ld.error or "")
    ok = fs._parse_loaded(b"<a>" * 50 + b"</a>" * 50, "x", "node.ndf")
    assert ok.error is None and ok.root is not None


def test_scanner_functions_stay_linear_on_hostile_text():
    t = time.time()
    blobs = [
        "class A {" + "x" * 300_000 + "{ }}",  # long identifier before a brace (was quadratic)
        '"' * 2_000_000, "'" * 2_000_000, '"\\"' * 300_000, "a(" * 1_000_000,
        "{" * 2_000_000, "}" * 2_000_000, "/*" * 1_000_000,
        "class A {" + "void m(){ }" * 200_000 + "}",
    ]
    for b in blobs:
        ca.java_members(b)
    markers = "IRTNODE_PROPERTY>" * 200_000
    assert list(ca.irtnode_payloads(markers)) == []
    many = "".join(f"<value name='IRTNODE_PROPERTY'>QUJD{i}</value>\n" for i in range(50_000))
    assert len(list(ca.irtnode_payloads(many))) <= ca.MAX_PAYLOADS_PER_FILE
    assert time.time() - t < 15
