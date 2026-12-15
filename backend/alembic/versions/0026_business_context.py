"""Keep owner-supplied planning context separate from internal business notes."""

import sqlalchemy as sa

from alembic import op

revision = "0026_business_context"
down_revision = "0025_runtime_operations"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "businesses",
        sa.Column("planning_context", sa.Text(), nullable=False, server_default=""),
    )


def downgrade() -> None:
    op.drop_column("businesses", "planning_context")
