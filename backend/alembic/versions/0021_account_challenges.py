"""Persist account challenges and shared authentication throttles."""

import sqlalchemy as sa

from alembic import op

revision = "0021_account_challenges"
down_revision = "0020_brain_provenance"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "account_challenges",
        sa.Column("digest", sa.String(64), primary_key=True),
        sa.Column("purpose", sa.String(12), nullable=False),
        sa.Column("email", sa.String(320), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_account_challenges_email", "account_challenges", ["email"])
    op.create_index("ix_account_challenges_expires_at", "account_challenges", ["expires_at"])
    op.create_table(
        "auth_rate_buckets",
        sa.Column("key", sa.String(64), primary_key=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("hits", sa.Integer(), nullable=False),
    )
    op.create_index("ix_auth_rate_buckets_expires_at", "auth_rate_buckets", ["expires_at"])


def downgrade() -> None:
    op.drop_table("auth_rate_buckets")
    op.drop_table("account_challenges")
