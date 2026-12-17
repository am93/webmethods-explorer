"""FTS5 search index over assets (unicode tokens + trigram when available)

Revision ID: 0002
Revises: 0001
"""
from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None

COLS = "name, qualified_name, description, package_name"
NEW = "new.name, new.qualified_name, new.description, new.package_name"
OLD = "old.name, old.qualified_name, old.description, old.package_name"


def _fts(table: str, tokenizer: str) -> None:
    op.execute(
        f"CREATE VIRTUAL TABLE {table} USING fts5({COLS}, content='asset', "
        f"content_rowid='rowid', tokenize=\"{tokenizer}\")"
    )
    op.execute(
        f"CREATE TRIGGER {table}_ai AFTER INSERT ON asset BEGIN "
        f"INSERT INTO {table}(rowid, {COLS}) VALUES (new.rowid, {NEW}); END"
    )
    op.execute(
        f"CREATE TRIGGER {table}_ad AFTER DELETE ON asset BEGIN "
        f"INSERT INTO {table}({table}, rowid, {COLS}) VALUES ('delete', old.rowid, {OLD}); END"
    )
    op.execute(
        f"CREATE TRIGGER {table}_au AFTER UPDATE ON asset BEGIN "
        f"INSERT INTO {table}({table}, rowid, {COLS}) VALUES ('delete', old.rowid, {OLD}); "
        f"INSERT INTO {table}(rowid, {COLS}) VALUES (new.rowid, {NEW}); END"
    )


def upgrade() -> None:
    _fts("asset_fts", "unicode61 remove_diacritics 2 tokenchars '._:'")
    try:
        # Trigram needs SQLite >= 3.34; fall back to FTS-only search otherwise.
        _fts("asset_fts_trigram", "trigram")
    except Exception:  # noqa: BLE001
        pass


def downgrade() -> None:
    for t in ("asset_fts", "asset_fts_trigram"):
        op.execute(f"DROP TABLE IF EXISTS {t}")
