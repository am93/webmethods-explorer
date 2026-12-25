"""SQLite online backups and staged restores.

Restore never replaces the live DB while the app runs: it is validated and copied to
``data/restore.pending``; ``apply_pending_restore`` swaps it in at the next startup.
"""
from __future__ import annotations

import logging
import os
import re
import shutil
import sqlite3
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

from app.portable.paths import AppPaths

log = logging.getLogger("wm_explorer.backup")

PENDING_NAME = "restore.pending"
PRE_MIGRATION_KEEP = 3
_FILENAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,150}\.db$")


class BackupError(Exception):
    """Invalid request (maps to 400/404)."""

    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


@dataclass(frozen=True)
class BackupInfo:
    file: str
    size: int
    created_at: datetime


def _info(p: Path) -> BackupInfo:
    st = p.stat()
    return BackupInfo(p.name, st.st_size, datetime.fromtimestamp(st.st_mtime, UTC))


def _ro_connect(path: Path) -> sqlite3.Connection:
    return sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True)


def create_backup(paths: AppPaths) -> BackupInfo:
    paths.backups.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(UTC).strftime("%Y%m%d-%H%M%S")
    dest = paths.backups / f"backup-{stamp}.db"
    n = 1
    while dest.exists():
        n += 1
        dest = paths.backups / f"backup-{stamp}-{n}.db"
    _sqlite_copy(paths.database_file, dest)
    return _info(dest)


def create_pre_migration_backup(paths: AppPaths, revision: str) -> None:
    paths.backups.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(UTC).strftime("%Y%m%d-%H%M%S-%f")
    _sqlite_copy(paths.database_file, paths.backups / f"pre-migration-{revision}-{stamp}.db")
    # A migration that keeps failing adds a copy of a half-migrated database at every start: the first copy of
    # this revision is the clean one and is never pruned.
    first = min(paths.backups.glob(f"pre-migration-{revision}-*.db"))
    others = sorted((p for p in paths.backups.glob("pre-migration-*.db") if p != first),
                    key=lambda p: p.stat().st_mtime_ns)
    # .tmp: left behind by a copy that was killed midway.
    for p in [*others[:-PRE_MIGRATION_KEEP], *paths.backups.glob("pre-migration-*.db.tmp")]:
        try:
            p.unlink(missing_ok=True)
        except OSError as exc:  # e.g. held open on Windows: the new copy exists, so carry on
            log.warning("Could not remove old copy %s: %s", p.name, exc)


def _sqlite_copy(src_path: Path, dest: Path, *, read_only: bool = False) -> None:
    """Online backup (consistent even with WAL and concurrent writers) via a temp file."""
    tmp = dest.with_name(dest.name + ".tmp")
    tmp.unlink(missing_ok=True)
    src = _ro_connect(src_path) if read_only else sqlite3.connect(str(src_path))
    try:
        dst = sqlite3.connect(str(tmp))
        try:
            src.backup(dst)
        finally:
            dst.close()
    except Exception:
        tmp.unlink(missing_ok=True)
        raise
    finally:
        src.close()
    if os.name == "posix":
        os.chmod(tmp, 0o600)
    os.replace(tmp, dest)


def list_backups(paths: AppPaths) -> list[BackupInfo]:
    if not paths.backups.is_dir():
        return []
    items = [
        _info(p) for p in paths.backups.iterdir()
        if p.is_file() and not p.is_symlink() and _FILENAME_RE.match(p.name)
    ]
    return sorted(items, key=lambda i: (i.created_at, i.file), reverse=True)


def _validate_db(path: Path) -> None:
    from app.database.database import known_revisions  # database.py imports this module

    try:
        conn = _ro_connect(path)
    except sqlite3.Error:
        raise BackupError("File is not a valid SQLite database") from None
    try:
        row = conn.execute("PRAGMA quick_check").fetchone()
        if not row or row[0] != "ok":
            raise BackupError("Database failed integrity check")
        has = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='alembic_version'"
        ).fetchone()
        if not has:
            raise BackupError("Not a webMethods Explorer database (no alembic_version table)")
        revisions = [r[0] for r in conn.execute("SELECT version_num FROM alembic_version")]
        if len(revisions) != 1 or revisions[0] not in known_revisions():
            raise BackupError("Unknown schema revision: the backup was made by a newer version of the app")
    except sqlite3.Error:
        raise BackupError("File is not a valid SQLite database") from None
    finally:
        conn.close()


def resolve_backup_file(paths: AppPaths, name: str) -> Path:
    if not isinstance(name, str) or not _FILENAME_RE.match(name) or ".." in name:
        raise BackupError("Invalid backup file name")
    root = paths.backups.resolve()
    candidate = root / name
    if candidate.is_symlink() or not candidate.is_file():
        raise BackupError("Backup not found", 404)
    if candidate.resolve().parent != root:
        raise BackupError("Invalid backup file name")
    return candidate


def stage_restore(paths: AppPaths, name: str) -> BackupInfo:
    src = resolve_backup_file(paths, name)
    _validate_db(src)
    pending = paths.data / PENDING_NAME
    tmp = pending.with_name(pending.name + ".tmp")
    paths.data.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(src, tmp)
    os.replace(tmp, pending)
    log.info("Restore of %s staged; applies at next startup", name)
    return _info(src)


def pending_restore_exists(paths: AppPaths) -> bool:
    return (paths.data / PENDING_NAME).is_file()


def cancel_pending_restore(paths: AppPaths) -> None:
    (paths.data / PENDING_NAME).unlink(missing_ok=True)


def _move_aside(db: Path) -> Path:
    """Rename a damaged database and its companions, so that nothing of it is lost."""
    aside = db.with_name(f"damaged-{datetime.now(UTC).strftime('%Y%m%d-%H%M%S-%f')}.db")
    moved: list[tuple[Path, Path]] = []
    try:
        # The database goes last: while it is in place, a retry never treats the -wal as a leftover to delete.
        for suffix in ("-wal", "-shm", ""):
            src, dst = Path(f"{db}{suffix}"), Path(f"{aside}{suffix}")
            if src.exists():
                os.replace(src, dst)
                moved.append((src, dst))
    except OSError:
        for src, dst in reversed(moved):
            os.replace(dst, src)
        raise
    log.warning("The current database is damaged; moved aside as %s", aside.name)
    return aside


def apply_pending_restore(paths: AppPaths) -> bool:
    """Call before the DB engine is created. Returns True if a restore was applied."""
    pending = paths.data / PENDING_NAME
    if not pending.is_file():
        return False
    try:
        _validate_db(pending)
    except BackupError as exc:
        log.error("Discarding invalid staged restore: %s", exc)
        pending.unlink(missing_ok=True)
        return False
    db = paths.database_file
    aside: Path | None = None
    try:
        if db.exists():
            paths.backups.mkdir(parents=True, exist_ok=True)
            stamp = datetime.now(UTC).strftime("%Y%m%d-%H%M%S")
            keep = paths.backups / f"pre-restore-{stamp}.db"
            n = 1
            while keep.exists():
                n += 1
                keep = paths.backups / f"pre-restore-{stamp}-{n}.db"
            try:
                # Includes anything still in the WAL. Read-only: closing a writable connection to a damaged
                # database can delete the -wal.
                _sqlite_copy(db, keep, read_only=True)
            except sqlite3.DatabaseError as exc:
                # Only damage (SQLITE_CORRUPT, SQLITE_NOTADB). A full disk or a lock keeps the database.
                if getattr(exc, "sqlite_errorcode", 0) & 0xFF not in (11, 26):
                    raise
                aside = _move_aside(db)
        # Not the database itself: os.replace overwrites it, and leaves it alone when it fails.
        for suffix in ("-wal", "-shm"):
            Path(str(db) + suffix).unlink(missing_ok=True)
        os.replace(pending, db)
    except Exception:
        if aside is None:
            log.exception("Applying staged restore failed; keeping current database")
        else:
            log.exception("Applying staged restore failed; the damaged database was moved aside as %s, "
                          "so the app starts with a new one until the restore succeeds", aside.name)
        return False
    log.info("Restored database from staged backup")
    return True
