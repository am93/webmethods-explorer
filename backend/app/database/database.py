"""Engine/session factory and programmatic Alembic migration."""
from __future__ import annotations

from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import Engine, create_engine, event, text
from sqlalchemy.orm import Session, sessionmaker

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


def run_migrations(engine: Engine) -> None:
    cfg = Config()
    cfg.set_main_option("script_location", str(MIGRATIONS_DIR))
    with engine.begin() as conn:
        cfg.attributes["connection"] = conn
        command.upgrade(cfg, "head")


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
