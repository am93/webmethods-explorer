"""Pool of reference tickets per instance (release check)

Revision ID: 0006
Revises: 0005
"""
import sqlalchemy as sa
from alembic import op

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    insp = sa.inspect(op.get_bind())  # idempotent: a test (or a restored backup) may re-run it
    if "ticket_pool" in insp.get_table_names():
        return
    op.create_table(
        "ticket_pool",
        sa.Column("instance_id", sa.String(32),
                  sa.ForeignKey("integration_server_instance.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("ticket", sa.String(64), primary_key=True),
        sa.Column("added_at", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("ticket_pool")
