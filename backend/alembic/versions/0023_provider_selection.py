"""Persist business and agent provider selections."""

import sqlalchemy as sa

from alembic import op

revision = "0023_provider_selection"
down_revision = "0022_provider_connections"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("businesses", sa.Column("llm_connection_id", sa.String(128), nullable=True))
    op.add_column("agents", sa.Column("llm_connection_id", sa.String(128), nullable=True))
    op.add_column("agents", sa.Column("llm_model_override", sa.String(200), nullable=True))


def downgrade() -> None:
    op.drop_column("agents", "llm_model_override")
    op.drop_column("agents", "llm_connection_id")
    op.drop_column("businesses", "llm_connection_id")
