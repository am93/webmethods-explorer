import os
import sqlite3
from pathlib import Path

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


def set_revision(db, *revisions):
    conn = sqlite3.connect(db)
    conn.execute("delete from alembic_version")
    conn.executemany("insert into alembic_version values (?)", [(r,) for r in revisions])
    conn.commit()
    conn.close()


@pytest.mark.parametrize("revisions", [("9999_from_the_future",), ()])
def test_restore_rejects_unknown_revision_when_staged(client, paths, revisions):
    name = client.post("/api/backup").json()["file"]
    set_revision(paths.backups / name, *revisions)
    r = client.post("/api/backup/restore", json={"file": name})
    assert r.status_code == 400 and "schema revision" in r.json()["detail"]
    assert not (paths.data / svc.PENDING_NAME).exists()


def test_restore_accepts_older_known_revision(client, paths):
    name = client.post("/api/backup").json()["file"]
    set_revision(paths.backups / name, "0001")
    assert client.post("/api/backup/restore", json={"file": name}).status_code == 200


def test_pending_with_unknown_revision_is_discarded(client, paths):
    add_instance(client, "live")
    name = client.post("/api/backup").json()["file"]
    client.__exit__(None, None, None)
    pending = paths.data / svc.PENDING_NAME
    pending.write_bytes((paths.backups / name).read_bytes())
    set_revision(pending, "9999_from_the_future")
    before = paths.database_file.read_bytes()
    assert svc.apply_pending_restore(paths) is False
    assert not pending.exists() and paths.database_file.read_bytes() == before


def test_staged_status_and_cancel(client, paths):
    assert client.get("/api/backup/restore").json() == {"staged": False}
    name = client.post("/api/backup").json()["file"]
    client.post("/api/backup/restore", json={"file": name})
    assert client.get("/api/backup/restore").json() == {"staged": True}
    refused = client.delete("/api/backup/restore", headers={"X-Requested-With": ""})
    assert refused.status_code == 403 and (paths.data / svc.PENDING_NAME).is_file()
    for _ in range(2):  # idempotent
        r = client.delete("/api/backup/restore")
        assert r.status_code == 200 and r.json() == {"staged": False}
    assert not (paths.data / svc.PENDING_NAME).exists()
    assert (paths.backups / name).is_file()


def stage_and_stop(client, paths):
    add_instance(client, "backed-up")
    name = client.post("/api/backup").json()["file"]
    client.post("/api/backup/restore", json={"file": name})
    client.__exit__(None, None, None)


def damage(paths):
    files = {"": b"junk" * 2048, "-wal": b"SENTINEL-WAL" * 10, "-shm": b"S" * 32768}
    for suffix, data in files.items():
        Path(f"{paths.database_file}{suffix}").write_bytes(data)
    return files


def test_damaged_live_database_is_moved_aside(client, paths):
    stage_and_stop(client, paths)
    files = damage(paths)
    assert svc.apply_pending_restore(paths) is True
    aside = [p for p in paths.data.glob("damaged-*") if p.suffix == ".db"]
    assert len(aside) == 1
    assert Path(f"{aside[0]}-wal").read_bytes() == files["-wal"]
    assert aside[0].read_bytes() == files[""]
    assert Path(f"{aside[0]}-shm").is_file()
    assert not Path(f"{paths.database_file}-wal").exists()
    conn = sqlite3.connect(paths.database_file)
    assert conn.execute("select name from integration_server_instance").fetchall() == [("backed-up",)]
    conn.close()
    assert not list(paths.backups.glob("pre-restore-*"))


def test_failed_move_aside_puts_the_files_back(client, paths, monkeypatch):
    stage_and_stop(client, paths)
    files = damage(paths)
    real = os.replace

    def replace(src, dst):
        if str(src) == str(paths.database_file):
            raise PermissionError("locked")
        real(src, dst)

    monkeypatch.setattr(svc.os, "replace", replace)
    assert svc.apply_pending_restore(paths) is False
    assert Path(f"{paths.database_file}-wal").read_bytes() == files["-wal"]
    assert not list(paths.data.glob("damaged-*"))
    assert (paths.data / svc.PENDING_NAME).is_file()


def test_safety_copy_failure_without_damage_keeps_the_database(client, paths, monkeypatch):
    stage_and_stop(client, paths)
    before = paths.database_file.read_bytes()

    def full(*_a, **_k):
        raise sqlite3.OperationalError("database or disk is full")

    monkeypatch.setattr(svc, "_sqlite_copy", full)
    assert svc.apply_pending_restore(paths) is False
    assert paths.database_file.read_bytes() == before
    assert (paths.data / svc.PENDING_NAME).is_file() and not list(paths.data.glob("damaged-*"))


@pytest.mark.parametrize("keep_shm", [True, False])
def test_safety_copy_includes_rows_still_in_the_wal(client, paths, keep_shm):
    stage_and_stop(client, paths)
    db = str(paths.database_file)
    conn = sqlite3.connect(db)
    conn.execute("pragma wal_autocheckpoint=0")
    conn.execute("create table only_in_wal(x)")
    conn.commit()
    crashed = {s: Path(db + s).read_bytes() for s in ("", "-wal", "-shm")}
    conn.close()
    if not keep_shm:
        del crashed["-shm"]
    for suffix, data in crashed.items():
        Path(db + suffix).write_bytes(data)
    assert svc.apply_pending_restore(paths) is True
    pre = list(paths.backups.glob("pre-restore-*.db"))
    copy = sqlite3.connect(pre[0])
    assert copy.execute("select count(*) from only_in_wal").fetchone() == (0,)
    copy.close()


@pytest.mark.parametrize("damaged", [False, True])
def test_failed_replace_never_removes_the_live_database(client, paths, monkeypatch, caplog, damaged):
    stage_and_stop(client, paths)
    if damaged:
        damage(paths)
    before = paths.database_file.read_bytes()
    real = os.replace

    def replace(src, dst):
        if str(src) == str(paths.data / svc.PENDING_NAME):
            raise PermissionError("locked")
        real(src, dst)

    monkeypatch.setattr(svc.os, "replace", replace)
    assert svc.apply_pending_restore(paths) is False
    assert (paths.data / svc.PENDING_NAME).is_file()
    if damaged:
        aside = next(p for p in paths.data.glob("damaged-*.db"))
        assert aside.read_bytes() == before
        assert aside.name in caplog.text and "keeping current database" not in caplog.text
    else:
        assert paths.database_file.read_bytes() == before
        assert "keeping current database" in caplog.text
