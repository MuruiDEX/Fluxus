"""Bind a local desktop device to its current business membership."""

import sqlalchemy as sa

from alembic import op

revision = "0024_runtime_devices"
down_revision = "0023_provider_selection"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "runtime_devices",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("business_id", sa.String(128), nullable=False),
        sa.Column("user_id", sa.String(128), nullable=False),
        sa.Column("proof_digest", sa.String(64), nullable=False),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True)),
        sa.ForeignKeyConstraint(
            ["user_id", "business_id"],
            ["memberships.user_id", "memberships.business_id"],
            ondelete="CASCADE",
        ),
    )
    op.create_index("ix_runtime_devices_owner", "runtime_devices", ["business_id", "user_id"])


def downgrade() -> None:
    op.drop_table("runtime_devices")
