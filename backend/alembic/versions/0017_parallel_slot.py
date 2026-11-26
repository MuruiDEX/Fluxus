"""Bounded second managed execution slot. Existing runs keep their first slot."""

import sqlalchemy as sa

from alembic import op

revision = "0017_parallel_slot"
down_revision = "0016_execution_events"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("project_runs", sa.Column("second_task_id", sa.String(128)))
    op.add_column("project_runs", sa.Column("second_task_generation", sa.Integer()))
    op.add_column("project_runs", sa.Column("second_recovered_generation", sa.Integer()))
    op.create_foreign_key(
        "fk_project_runs_second_task",
        "project_runs",
        "tasks",
        ["business_id", "project_id", "second_task_id"],
        ["business_id", "project_id", "id"],
    )
    op.create_check_constraint(
        "ck_project_runs_second_task",
        "project_runs",
        "(second_task_id IS NULL) = (second_task_generation IS NULL) AND "
        "(second_task_id IS NULL OR (active_task_id IS NOT NULL AND "
        "second_task_id <> active_task_id AND second_task_generation > 0)) AND "
        "(second_recovered_generation IS NULL OR (second_task_generation IS NOT NULL "
        "AND second_recovered_generation = second_task_generation + 1))",
    )


def downgrade() -> None:
    op.execute("LOCK TABLE project_runs IN ACCESS EXCLUSIVE MODE")
    if op.get_bind().scalar(
        sa.text("SELECT EXISTS (SELECT 1 FROM project_runs WHERE second_task_id IS NOT NULL)")
    ):
        raise RuntimeError("Drain second execution slots before downgrading")
    op.drop_constraint("ck_project_runs_second_task", "project_runs", type_="check")
    op.drop_constraint("fk_project_runs_second_task", "project_runs", type_="foreignkey")
    for column in ("second_recovered_generation", "second_task_generation", "second_task_id"):
        op.drop_column("project_runs", column)
