"""Pre-migration copies and self-healing search triggers (run at every startup)."""
import sqlite3
from pathlib import Path

import pytest
from alembic import command
from sqlalchemy import text

from app.database.database import create_db_engine, make_session_factory, run_migrations
from app.database.models import Asset, IntegrationServerInstance
from app.services.backup_service import create_backup, list_backups

TRIGGER_SQL = "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name"


@pytest.fixture
def engine(paths):
    paths.ensure()
    engine = create_db_engine(paths.database_file)
    yield engine
    engine.dispose()


def _set_revision(engine, rev):
    with engine.begin() as c:
        c.execute(text("UPDATE alembic_version SET version_num = :r"), {"r": rev})


def _copies(paths):
    return sorted(paths.backups.glob("pre-migration-*.db"))


def _add_asset(engine, name):
    with make_session_factory(engine)() as s:
        inst = IntegrationServerInstance(name="i", host="h", port=1, username="u")
        s.add(inst)
        s.flush()
        s.add(Asset(instance_id=inst.id, package_name="P", qualified_name=f"p:{name}", name=name,
                    asset_type="flow_service"))
        s.commit()


def test_no_copy_for_new_or_current_database(engine, paths):
    run_migrations(engine, paths)
    run_migrations(engine, paths)
    assert _copies(paths) == []


def test_pending_migration_copies_the_database_first(engine, paths):
    run_migrations(engine)
    _add_asset(engine, "keepme")
    _set_revision(engine, "0006")
    run_migrations(engine, paths)

    [copy] = _copies(paths)
    assert copy.name in [b.file for b in list_backups(paths)]  # restorable from the UI
    with sqlite3.connect(copy) as c:
        assert c.execute("SELECT version_num FROM alembic_version").fetchone() == ("0006",)
        assert c.execute("SELECT name FROM asset").fetchone() == ("keepme",)
    c.close()


def test_no_copy_for_unknown_revision(engine, paths):
    run_migrations(engine)
    _set_revision(engine, "9999")  # written by a newer app
    with pytest.raises(Exception, match="9999"):
        run_migrations(engine, paths)
    assert _copies(paths) == []


def test_repeated_failures_keep_the_first_copy_and_a_bounded_number(engine, paths, monkeypatch):
    run_migrations(engine)
    manual = create_backup(paths).file
    _set_revision(engine, "0006")

    def fail(*_a, **_k):
        raise RuntimeError("boom")

    monkeypatch.setattr(command, "upgrade", fail)
    for i in range(8):
        with pytest.raises(RuntimeError):
            run_migrations(engine, paths)
        if i == 0:
            first = _copies(paths)[0]
    assert first in _copies(paths)
    assert len(_copies(paths)) == 4
    assert (paths.backups / manual).is_file()


@pytest.mark.parametrize("kind", ["ai", "ad", "au"])
def test_missing_search_trigger_is_recreated_and_index_rebuilt(engine, paths, kind):
    run_migrations(engine)
    with engine.connect() as c:
        original = c.execute(text(TRIGGER_SQL)).all()
    assert original
    _add_asset(engine, "oldname")
    with engine.begin() as c:
        for name, _ in original:
            if name.endswith(kind):
                c.execute(text(f"DROP TRIGGER {name}"))
        # changes made while damaged, which the index never saw
        c.execute(text("UPDATE asset SET name = 'newname', qualified_name = 'p:newname'"))

    run_migrations(engine, paths)

    tables = [n[:-3] for n, _ in original if n.endswith("_au")]
    with engine.connect() as c:
        assert c.execute(text(TRIGGER_SQL)).all() == original
        for t in tables:
            def hits(word, table=t):
                return c.execute(text(f"SELECT COUNT(*) FROM {table} WHERE {table} MATCH :w"),
                                 {"w": f'"{word}"'}).scalar()
            assert hits("newname") == 1
            assert hits("oldname") == 0 and hits("p:oldname") == 0
    with engine.begin() as c:  # later changes are indexed again
        c.execute(text("UPDATE asset SET name = 'third'"))
    with engine.connect() as c:
        for t in tables:
            assert c.execute(text(f"SELECT COUNT(*) FROM {t} WHERE {t} MATCH 'third'")).scalar() == 1


def test_startup_takes_the_copy(client, paths):
    from fastapi.testclient import TestClient

    from app.main import create_app

    assert _copies(paths) == []
    _set_revision(client.app.state.engine, "0006")
    with TestClient(create_app(paths)):
        pass
    assert len(_copies(paths)) == 1


def test_failed_prune_does_not_block_the_upgrade(engine, paths, monkeypatch, caplog):
    run_migrations(engine)
    _set_revision(engine, "0006")
    paths.backups.mkdir(parents=True, exist_ok=True)
    for i in range(5):
        (paths.backups / f"pre-migration-0005-{i}.db").touch()

    real_unlink = Path.unlink

    def locked(self, *a, **k):
        if self.name.startswith("pre-migration-0005-"):
            raise PermissionError("in use")
        real_unlink(self, *a, **k)

    monkeypatch.setattr(Path, "unlink", locked)
    monkeypatch.setattr(command, "upgrade", lambda *_a, **_k: None)
    run_migrations(engine, paths)
    assert "Could not remove old copy" in caplog.text


def test_leftover_temp_copies_are_removed(engine, paths):
    run_migrations(engine)
    _set_revision(engine, "0006")
    paths.backups.mkdir(parents=True, exist_ok=True)
    leftover = paths.backups / "pre-migration-0006-killed.db.tmp"
    other = paths.backups / "backup-x.db.tmp"
    leftover.touch()
    other.touch()
    run_migrations(engine, paths)
    assert not leftover.exists()
    assert other.exists()


def test_failed_trigger_heal_does_not_stop_startup(paths, engine, monkeypatch):
    def broken(_conn):
        raise sqlite3.OperationalError("database disk image is malformed")

    monkeypatch.setattr("app.database.database._ensure_search_triggers", broken)
    run_migrations(engine, paths)
    with engine.connect() as c:
        assert c.execute(text("SELECT version_num FROM alembic_version")).scalar()
