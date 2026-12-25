"""Engine/session factory and programmatic Alembic migration."""
from __future__ import annotations

import logging
from pathlib import Path

from alembic import command
from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import Engine, create_engine, event, text
from sqlalchemy.orm import Session, sessionmaker

from app.portable.paths import AppPaths
from app.services.backup_service import create_pre_migration_backup

MIGRATIONS_DIR = Path(__file__).resolve().parent / "migrations"


def create_db_engine(db_file: Path) -> Engine:
    # as_posix keeps Windows paths / spaces / non-ASCII intact in the URL.
    # File databases use a QueuePool (verified: 5 + 10 overflow by default). Scans read from up to 16 worker
    # threads while the API serves requests, so the pool is widened; every pooled connection gets the pragmas
    # below through the "connect" event (incl. busy_timeout).
    engine = create_engine(f"sqlite:///{db_file.as_posix()}", future=True, pool_size=10, max_overflow=20)

    @event.listens_for(engine, "connect")
    def _pragmas(dbapi_conn, _record):  # noqa: ANN001
        cur = dbapi_conn.cursor()
        cur.execute("PRAGMA foreign_keys=ON")
        cur.execute("PRAGMA journal_mode=WAL")
        cur.execute("PRAGMA synchronous=NORMAL")
        cur.execute("PRAGMA busy_timeout=30000")  # wait for a competing writer instead of failing after 5 s
        cur.close()

    return engine


def make_session_factory(engine: Engine) -> sessionmaker[Session]:
    return sessionmaker(engine, expire_on_commit=False)


log = logging.getLogger(__name__)

# Same columns and trigger bodies as migration 0002.
_FTS_COLS = "name, qualified_name, description, package_name"
_NEW = "new.rowid, new.name, new.qualified_name, new.description, new.package_name"
_OLD = "old.rowid, old.name, old.qualified_name, old.description, old.package_name"


def _search_triggers(table: str) -> dict[str, str]:
    insert = f"INSERT INTO {table}(rowid, {_FTS_COLS}) VALUES ({_NEW});"
    delete = f"INSERT INTO {table}({table}, rowid, {_FTS_COLS}) VALUES ('delete', {_OLD});"
    return {
        f"{table}_{kind}": f"CREATE TRIGGER {table}_{kind} AFTER {event_} ON asset BEGIN {body} END"
        for kind, event_, body in (("ai", "INSERT", insert), ("ad", "DELETE", delete),
                                   ("au", "UPDATE", f"{delete} {insert}"))
    }


def _ensure_search_triggers(conn) -> None:  # noqa: ANN001
    """Heal a database left without triggers by an interrupted migration (DDL there does not roll back)."""
    query = text("SELECT name FROM sqlite_master WHERE type IN ('table', 'trigger')")
    existing = set(conn.execute(query).scalars())
    for table in ("asset_fts", "asset_fts_trigram"):  # trigram is optional
        if table not in existing:
            continue
        missing = {n: sql for n, sql in _search_triggers(table).items() if n not in existing}
        if not missing:
            continue
        # Rebuild first: it opens the transaction, so a kill here cannot leave triggers over a stale index.
        conn.execute(text(f"INSERT INTO {table}({table}) VALUES ('rebuild')"))
        for sql in missing.values():
            conn.execute(text(sql))


def _scripts() -> tuple[Config, ScriptDirectory]:
    cfg = Config()
    cfg.set_main_option("script_location", str(MIGRATIONS_DIR))
    return cfg, ScriptDirectory.from_config(cfg)


def known_revisions() -> set[str]:
    return {r.revision for r in _scripts()[1].walk_revisions()}


def run_migrations(engine: Engine, paths: AppPaths | None = None) -> None:
    """Upgrade to head. With ``paths``, an existing database that needs an upgrade is copied first."""
    cfg, script = _scripts()
    if paths is not None:
        with engine.connect() as conn:
            current = MigrationContext.configure(conn).get_current_revision()
        # Not for a new database, nor an unknown (newer) revision: upgrade() fails on that without changes.
        if current != script.get_current_head() and current in known_revisions():
            create_pre_migration_backup(paths, current)
    with engine.begin() as conn:
        cfg.attributes["connection"] = conn
        command.upgrade(cfg, "head")
    try:
        with engine.begin() as conn:
            _ensure_search_triggers(conn)
    except Exception:  # search is stale until a later start heals it; the rest of the app works
        log.exception("Could not recreate the search triggers")


def database_status(engine: Engine) -> dict[str, object]:
    with engine.connect() as conn:
        rev = conn.execute(text("SELECT version_num FROM alembic_version")).scalar()
        sqlite_version = conn.execute(text("select sqlite_version()")).scalar()
        counts = {
            t: conn.execute(text(f"SELECT COUNT(*) FROM {t}")).scalar()  # noqa: S608 - fixed names
            for t in ("integration_server_instance", "package", "asset", "dependency", "scan")
        }
    return {
        "path": str(engine.url.database),
        "schema_revision": rev,
        "sqlite_version": sqlite_version,
        "counts": counts,
    }
