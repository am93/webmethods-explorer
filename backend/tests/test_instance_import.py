from pathlib import Path

import pytest
from sqlalchemy import select

from app.database.database import create_db_engine, make_session_factory, run_migrations
from app.database.models import IntegrationServerInstance
from app.services.credentials import InMemoryCredentialStore
from app.services.instance_import import import_instances_file

EXAMPLE = Path(__file__).resolve().parents[2] / "config" / "instances.example.yaml"


@pytest.fixture
def sf(tmp_path):
    engine = create_db_engine(tmp_path / "t.db")
    run_migrations(engine)
    yield make_session_factory(engine)
    engine.dispose()


def rows(sf):
    with sf() as s:
        return {i.name: i for i in s.scalars(select(IntegrationServerInstance))}


def test_example_file_imports_and_is_idempotent(sf):
    store = InMemoryCredentialStore()
    r = import_instances_file(sf, EXAMPLE, store)
    assert r.created == ["dev-is"] and not r.errors
    assert any("WM_DEV_IS_PASSWORD" in w for w in r.warnings)
    i = rows(sf)["dev-is"]
    assert (i.host, i.port, i.protocol, i.credential_ref) == (
        "is-dev.example.com", 5543, "https", "env:WM_DEV_IS_PASSWORD")
    r2 = import_instances_file(sf, EXAMPLE, store)
    assert r2.updated == ["dev-is"] and not r2.created
    assert len(rows(sf)) == 1


def test_upsert_updates_fields(sf, tmp_path):
    f = tmp_path / "i.yaml"
    f.write_text("instances:\n  - {name: a, host: h1, port: 1, username: u}\n")
    import_instances_file(sf, f, InMemoryCredentialStore())
    f.write_text("instances:\n  - {name: a, host: h2, port: 2, username: u2, timeout_s: 9}\n")
    r = import_instances_file(sf, f, InMemoryCredentialStore())
    i = rows(sf)["a"]
    assert r.updated == ["a"] and (i.host, i.port, i.username, i.timeout_s) == ("h2", 2, "u2", 9)


def test_plaintext_password_rejected(sf, tmp_path):
    f = tmp_path / "i.yaml"
    f.write_text("instances:\n  - {name: a, host: h, port: 1, username: u, password: hunter2}\n")
    r = import_instances_file(sf, f, InMemoryCredentialStore())
    assert r.errors and "hunter2" not in " ".join(r.errors) and not rows(sf)


def test_invalid_entries_dont_block_valid(sf, tmp_path):
    f = tmp_path / "i.yaml"
    f.write_text(
        "instances:\n"
        "  - {name: bad, host: 'http://x', port: 1, username: u}\n"
        "  - {name: ok, host: h, port: 1, username: u}\n"
        "  - {name: ok, host: h, port: 1, username: u}\n"
        "  - {name: x, host: h, port: 1, username: u, surprise: 1}\n"
        "  - notamap\n"
    )
    r = import_instances_file(sf, f, InMemoryCredentialStore())
    assert r.created == ["ok"] and len(r.errors) == 4 and set(rows(sf)) == {"ok"}


def test_bad_file(sf, tmp_path):
    assert import_instances_file(sf, tmp_path / "missing.yaml", InMemoryCredentialStore()).errors
    f = tmp_path / "x.yaml"
    f.write_text("just: a mapping\n")
    assert import_instances_file(sf, f, InMemoryCredentialStore()).errors


def test_replaced_keyring_ref_is_deleted(sf, tmp_path):
    store = InMemoryCredentialStore()
    with sf() as s:
        i = IntegrationServerInstance(name="a", host="h", port=1, username="u",
                                      credential_ref=store.store("k1", "pw"))
        s.add(i)
        s.commit()
    f = tmp_path / "i.yaml"
    f.write_text("instances:\n  - {name: a, host: h, port: 1, username: u, password_env: MY_PW}\n")
    import_instances_file(sf, f, store)
    assert store.secrets == {} and rows(sf)["a"].credential_ref == "env:MY_PW"
