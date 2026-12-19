from fastapi.testclient import TestClient
from sqlalchemy import text

from app.main import create_app
from app.version import __version__


def test_health_and_version(client):
    assert client.get("/api/health").json() == {"status": "ok"}
    v = client.get("/api/version").json()
    assert v["version"] == __version__ and "git_commit" in v and "build_date" in v


def test_database_initialised_with_fts(client, paths):
    assert paths.database_file.is_file()
    s = client.get("/api/database/status").json()
    assert s["schema_revision"] == "0006"
    assert set(s["counts"]) >= {"asset", "dependency", "scan"}


def test_fts_triggers_index_assets(client):
    engine = client.app.state.engine
    with engine.begin() as c:
        c.execute(text("INSERT INTO integration_server_instance(id,name,host,port,protocol,username,verify_tls,timeout_s,scan_config,created_at,updated_at) VALUES('i','n','h',1,'http','u',1,5,'{}',0,0)"))
        c.execute(text("INSERT INTO asset(id,instance_id,package_name,qualified_name,namespace_path,name,asset_type,first_discovered_at,extraction_status) VALUES('a','i','Pkg','my.ns:processOrder','my.ns','processOrder','flow',0,'ok')"))
        hit = c.execute(text("SELECT count(*) FROM asset_fts WHERE asset_fts MATCH 'processOrder'")).scalar()
        tri = c.execute(text("SELECT count(*) FROM asset_fts_trigram WHERE asset_fts_trigram MATCH 'cessOrd'")).scalar()
    assert hit == 1 and tri == 1


def test_data_persists_across_restart(paths, tmp_path):
    static = tmp_path / "x"
    with TestClient(create_app(paths, static=static)) as c:
        with c.app.state.engine.begin() as conn:
            conn.execute(text("INSERT INTO application_settings(key,value) VALUES('k','\"v\"')"))
    with TestClient(create_app(paths, static=static)) as c:  # re-run migrations on existing DB
        with c.app.state.engine.connect() as conn:
            assert conn.execute(text("SELECT value FROM application_settings WHERE key='k'")).scalar() == '"v"'


def test_spa_serving_and_traversal_guard(paths, tmp_path):
    static = tmp_path / "dist"
    (static / "assets").mkdir(parents=True)
    (static / "index.html").write_text("<html>app</html>")
    (tmp_path / "secret.txt").write_text("secret")
    with TestClient(create_app(paths, static=static)) as c:
        assert "app" in c.get("/").text
        assert "app" in c.get("/some/client/route").text
        assert "secret" not in c.get("/..%2fsecret.txt").text
        assert c.get("/api/nope").status_code == 404
