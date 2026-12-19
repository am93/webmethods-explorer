"""Ticket numbers and last change date parsed from the node comment (asset.description)

Revision ID: 0005
Revises: 0004
"""
import sqlalchemy as sa
from alembic import op

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None

# The AFTER UPDATE triggers of the FTS index (migration 0002; the trigram one may not exist). The backfill only
# sets last_change_date, which is not indexed, so they are switched off meanwhile: firing them rewrote the index
# for every row (about 32 s per 100k assets).
FTS_UPDATE_TRIGGERS = ("asset_fts_au", "asset_fts_trigram_au")


def upgrade() -> None:
    # Importing app code in a migration is intentional: the backfill must parse exactly like the scanner does.
    from app.scanner.change_log import parse_change_log

    insp = sa.inspect(op.get_bind())  # idempotent: a test (or a restored backup) may re-run it
    if "last_change_date" not in {c["name"] for c in insp.get_columns("asset")}:
        op.add_column("asset", sa.Column("last_change_date", sa.Date(), nullable=True))
    if "asset_ticket" in insp.get_table_names():
        op.drop_table("asset_ticket")
    op.create_table(
        "asset_ticket",
        sa.Column("asset_id", sa.String(32), sa.ForeignKey("asset.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("instance_id", sa.String(32), nullable=False),
        sa.Column("ticket", sa.String(64), primary_key=True),
    )
    op.create_index("ix_asset_ticket_instance_ticket", "asset_ticket", ["instance_id", "ticket"])

    conn = op.get_bind()
    # Recreated from their own stored SQL, so they come back identical (also when the backfill raises).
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
            sa.text("SELECT id, instance_id, description FROM asset WHERE id > :last "
                    "AND description IS NOT NULL ORDER BY id LIMIT 2000"),
            {"last": last},
        ).all()
        if not rows:
            break
        for aid, iid, desc in rows:
            last = aid
            info = parse_change_log(desc)
            if info.last_date is None:
                continue
            conn.execute(sa.text("UPDATE asset SET last_change_date = :d WHERE id = :i"),
                         {"d": info.last_date.isoformat(), "i": aid})
            for t in info.tickets:
                conn.execute(sa.text("INSERT INTO asset_ticket (asset_id, instance_id, ticket) VALUES (:a, :n, :t)"),
                             {"a": aid, "n": iid, "t": t})


def downgrade() -> None:
    op.drop_index("ix_asset_ticket_instance_ticket", table_name="asset_ticket")
    op.drop_table("asset_ticket")
    op.drop_column("asset", "last_change_date")
