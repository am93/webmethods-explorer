"""Free-form tickets (``TSK-1234`` anywhere in the node comment) for assets stored before the fallback search

Additive only: re-parses the stored comment (``asset.description``) of every asset with the current parser and
INSERTs the asset_ticket rows that are missing; ``last_change_date`` is set only where it is still empty. Existing
rows and dates are never removed or changed, and re-running it changes nothing. Removed assets are included too,
so an asset that comes back unchanged (and is therefore not re-parsed by the scan) already has its tickets.

Scans re-parse a comment only when it changes, so after this migration stored tickets equal what the current
parser finds in the stored comment, and no rescan is needed.

Revision ID: 0007
Revises: 0006
"""
import sqlalchemy as sa
from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None

# Same reason as in 0005: setting last_change_date must not rewrite the FTS index for every row.
FTS_UPDATE_TRIGGERS = ("asset_fts_au", "asset_fts_trigram_au")


def upgrade() -> None:
    # Importing app code in a migration is intentional: the backfill must parse exactly like the scanner does.
    from app.scanner.change_log import parse_change_log

    conn = op.get_bind()
    insp = sa.inspect(conn)
    tables = set(insp.get_table_names())
    if "asset" not in tables or "asset_ticket" not in tables:
        return
    if "last_change_date" not in {c["name"] for c in insp.get_columns("asset")}:
        return
    triggers = conn.execute(
        sa.text("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND name IN (:a, :b)"),
        {"a": FTS_UPDATE_TRIGGERS[0], "b": FTS_UPDATE_TRIGGERS[1]},
    ).all()
    for name, _ in triggers:
        conn.execute(sa.text(f'DROP TRIGGER IF EXISTS "{name}"'))
    try:
        _backfill(conn, parse_change_log)
    finally:
        for name, sql in triggers:
            conn.execute(sa.text(f'DROP TRIGGER IF EXISTS "{name}"'))
            conn.execute(sa.text(sql))


def _backfill(conn, parse_change_log) -> None:
    last = ""
    while True:  # keyset pages: never the whole table in memory
        rows = conn.execute(
            sa.text("SELECT id, instance_id, description, last_change_date FROM asset WHERE id > :last "
                    "AND description IS NOT NULL ORDER BY id LIMIT 2000"),
            {"last": last},
        ).all()
        if not rows:
            break
        dates: list[dict] = []
        tickets: list[dict] = []
        for aid, iid, desc, stored_date in rows:
            last = aid
            info = parse_change_log(desc)
            if info.last_date is not None and stored_date is None:
                dates.append({"d": info.last_date.isoformat(), "i": aid})
            tickets.extend({"a": aid, "n": iid, "t": t} for t in info.tickets)
        if dates:  # one executemany per page
            conn.execute(sa.text("UPDATE asset SET last_change_date = :d "
                                 "WHERE id = :i AND last_change_date IS NULL"), dates)
        if tickets:
            conn.execute(sa.text("INSERT OR IGNORE INTO asset_ticket (asset_id, instance_id, ticket) "
                                 "VALUES (:a, :n, :t)"), tickets)


def downgrade() -> None:
    pass  # additive data backfill: nothing to undo in the schema
