import sqlite3

import pytest
from _mount import make_client

from app.database.models import IntegrationServerInstance
from app.services import backup_service as svc


@pytest.fixture
def client(paths, tmp_path):
    with make_client(paths, tmp_path) as c:
        yield c


def add_instance(client, name):
    with client.app.state.session_factory() as s:
        s.add(IntegrationServerInstance(name=name, host="h", port=1, username="u"))
        s.commit()


def test_backup_and_list(client, paths):
    add_instance(client, "one")
    r = client.post("/api/backup")
    assert r.status_code == 200
    b = r.json()
    assert b["file"].startswith("backup-") and b["file"].endswith(".db") and b["size"] > 0
    assert (paths.backups / b["file"]).is_file()
    assert not list(paths.backups.glob("*.tmp"))
    r2 = client.post("/api/backup").json()
    assert r2["file"] != b["file"]  # same-second collision handled
    names = [x["file"] for x in client.get("/api/backups").json()]
    assert {b["file"], r2["file"]} <= set(names)
    conn = sqlite3.connect(paths.backups / b["file"])
    assert conn.execute("select name from integration_server_instance").fetchall() == [("one",)]
    conn.close()


@pytest.mark.parametrize("name", [
    "../x.db", "..\\x.db", "/etc/passwd", "a/b.db", "..", "x.db/../../y.db",
    "nonexistent.db", "backup.txt", "", ".hidden.db", "%2e%2e%2fx.db",
])
def test_restore_rejects_bad_names(client, name):
    r = client.post("/api/backup/restore", json={"file": name})
    assert r.status_code in (400, 404, 422)


def test_restore_rejects_traversal_to_existing_file(client, paths):
    (paths.home / "outside.db").write_bytes(b"x")
    assert client.post("/api/backup/restore", json={"file": "../outside.db"}).status_code == 400


def test_restore_rejects_corrupt_and_foreign(client, paths):
    (paths.backups / "corrupt.db").write_bytes(b"this is not sqlite" * 100)
    assert client.post("/api/backup/restore", json={"file": "corrupt.db"}).status_code == 400
    c = sqlite3.connect(paths.backups / "foreign.db")
    c.execute("create table t(x)")
    c.commit()
    c.close()
    r = client.post("/api/backup/restore", json={"file": "foreign.db"})
    assert r.status_code == 400 and "alembic_version" in r.json()["detail"]
    assert not (paths.data / svc.PENDING_NAME).exists()


def test_restore_round_trip(client, paths):
    add_instance(client, "before")
    name = client.post("/api/backup").json()["file"]
    add_instance(client, "after")
    r = client.post("/api/backup/restore", json={"file": name})
    assert r.status_code == 200 and r.json()["restart_required"] is True
    assert (paths.data / svc.PENDING_NAME).is_file()
    # live DB untouched until restart
    with client.app.state.session_factory() as s:
        assert s.query(IntegrationServerInstance).count() == 2
    client.__exit__(None, None, None)  # engine disposed = app stopped
    assert svc.apply_pending_restore(paths) is True
    assert not (paths.data / svc.PENDING_NAME).exists()
    pre = list(paths.backups.glob("pre-restore-*.db"))
    assert len(pre) == 1
    conn = sqlite3.connect(paths.database_file)
    assert conn.execute("select name from integration_server_instance").fetchall() == [("before",)]
    conn.close()
    conn = sqlite3.connect(pre[0])
    assert {r[0] for r in conn.execute("select name from integration_server_instance")} == {"before", "after"}
    conn.close()


def test_apply_without_pending_and_invalid_pending(paths):
    paths.ensure()
    assert svc.apply_pending_restore(paths) is False
    (paths.data / svc.PENDING_NAME).write_bytes(b"garbage" * 50)
    assert svc.apply_pending_restore(paths) is False
    assert not (paths.data / svc.PENDING_NAME).exists()
