"""Index dependency FK columns (asset/instance deletes were quadratic)

Revision ID: 0003
Revises: 0002
"""
from alembic import op

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("CREATE INDEX IF NOT EXISTS ix_dep_source_asset ON dependency (source_asset_id)")
    op.execute("CREATE INDEX IF NOT EXISTS ix_dep_target_asset ON dependency (target_asset_id)")


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS ix_dep_target_asset")
    op.execute("DROP INDEX IF EXISTS ix_dep_source_asset")
