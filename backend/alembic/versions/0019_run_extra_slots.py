"""Extend managed capacity while retaining the original two run slots."""

import sqlalchemy as sa

from alembic import op

revision = "0019_run_extra_slots"
down_revision = "0018_attempt_end"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "run_extra_slots",
        sa.Column("business_id", sa.String(128), primary_key=True),
        sa.Column("project_id", sa.String(128), primary_key=True),
        sa.Column("task_id", sa.String(128), primary_key=True),
        sa.Column("generation", sa.Integer(), nullable=False),
        sa.Column("recovered_generation", sa.Integer()),
        sa.ForeignKeyConstraint(
            ["business_id", "project_id"], ["project_runs.business_id", "project_runs.project_id"],
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["business_id", "project_id", "task_id"], ["tasks.business_id", "tasks.project_id", "tasks.id"],
        ),
        sa.CheckConstraint("generation > 0 AND (recovered_generation IS NULL "
                           "OR recovered_generation = generation + 1)"),
    )


def downgrade() -> None:
    op.execute("LOCK TABLE run_extra_slots IN ACCESS EXCLUSIVE MODE")
    if op.get_bind().scalar(sa.text("SELECT EXISTS (SELECT 1 FROM run_extra_slots)")):
        raise RuntimeError("Drain extra execution slots before downgrade.")
    op.drop_table("run_extra_slots")
