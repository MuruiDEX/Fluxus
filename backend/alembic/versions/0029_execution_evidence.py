"""Preserve sub-cent charges, task criteria and scoped execution evidence."""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

from alembic import op

revision = "0029_execution_evidence"
down_revision = "0028_conversations"
branch_labels = None
depends_on = None

CHARGES = (
    ("usage_records", "cost_amount"),
    ("usage_reconciliations", "amount"),
    ("tasks", "cost_accrued"),
    ("projects", "ai_spent"),
)


def upgrade():
    for table, field in CHARGES:
        op.alter_column(table, field, type_=sa.Numeric(22, 12))
    op.add_column("tasks", sa.Column("acceptance", JSONB()))
    op.add_column("usage_records", sa.Column("generations", JSONB()))
    op.add_column("runtime_operations", sa.Column("started_by", sa.String(128)))
    op.add_column("runtime_operations", sa.Column("started_at", sa.DateTime(timezone=True)))


def downgrade():
    for table, field in CHARGES:
        if op.get_bind().scalar(
            sa.text(f"SELECT EXISTS (SELECT 1 FROM {table} WHERE {field} <> round({field}, 2))")
        ):
            raise RuntimeError("Cannot downgrade without losing sub-cent charges.")
    for table, field in CHARGES:
        op.alter_column(table, field, type_=sa.Numeric(12, 2))
    op.drop_column("runtime_operations", "started_at")
    op.drop_column("runtime_operations", "started_by")
    op.drop_column("usage_records", "generations")
    op.drop_column("tasks", "acceptance")
