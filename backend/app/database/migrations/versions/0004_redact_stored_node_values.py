"""Remove secret-looking values and opaque blobs from stored asset data (see app/security.py)

Revision ID: 0004
Revises: 0003
"""
import json

import sqlalchemy as sa
from alembic import op

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None


def _scrub(table: str, last) -> None:
    from app.security import sanitize_raw

    conn = op.get_bind()
    while True:  # keyset pages: never the whole table in memory
        rows = conn.execute(
            sa.text(f"SELECT id, raw FROM {table} WHERE id > :last AND raw IS NOT NULL ORDER BY id LIMIT 2000"),  # noqa: S608
            {"last": last},
        ).all()
        if not rows:
            return
        for rid, raw in rows:
            last = rid
            try:
                data = json.loads(raw) if isinstance(raw, str) else raw
            except ValueError:
                continue
            clean = sanitize_raw(data)
            if clean != data:
                conn.execute(sa.text(f"UPDATE {table} SET raw = :r WHERE id = :i"),  # noqa: S608
                             {"r": json.dumps(clean), "i": rid})


def upgrade() -> None:
    _scrub("asset", "")  # text ids
    _scrub("asset_snapshot", 0)  # integer ids


def downgrade() -> None:
    pass  # removed data cannot come back
