"""Track each Team Lead cycle within its existing project."""

import sqlalchemy as sa

from alembic import op
from app.persistence.base import ID_LEN

revision = "0027_project_lifecycle"
down_revision = "0026_business_context"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "projects", sa.Column("archived", sa.Boolean(), nullable=False, server_default=sa.false())
    )
    op.add_column("briefs", sa.Column("cycle", sa.Integer()))
    op.add_column("briefs", sa.Column("previous_brief_id", sa.String(ID_LEN)))
    op.add_column("briefs", sa.Column("cycle_task_ids", sa.JSON()))
    op.create_index(
        "uq_brief_project_cycle", "briefs", ["business_id", "project_id", "cycle"], unique=True
    )
    op.add_column("agents", sa.Column("ai_budget", sa.Numeric(12, 2)))
    op.create_check_constraint("ck_agents_ai_budget_nonneg", "agents", "ai_budget >= 0")
    op.add_column("budget_reservations", sa.Column("agent_id", sa.String(ID_LEN)))
    op.execute(
        sa.text(
            "UPDATE budget_reservations AS hold SET agent_id = COALESCE("
            "(SELECT usage.agent_id FROM usage_records AS usage "
            "WHERE usage.business_id = hold.business_id AND usage.id = hold.usage_record_id), "
            "task.owner_agent_id) FROM tasks AS task "
            "WHERE task.business_id = hold.business_id AND task.project_id = hold.project_id "
            "AND task.id = hold.task_id"
        )
    )
    op.create_index(
        "ix_budget_reservations_business_agent", "budget_reservations", ["business_id", "agent_id"]
    )


def downgrade() -> None:
    if (
        op.get_bind()
        .execute(
            sa.text(
                "SELECT EXISTS (SELECT 1 FROM briefs WHERE previous_brief_id IS NOT NULL) "
                "OR EXISTS (SELECT 1 FROM projects WHERE archived) "
                "OR EXISTS (SELECT 1 FROM agents WHERE ai_budget IS NOT NULL)"
            )
        )
        .scalar_one()
    ):
        raise RuntimeError("Restore a pre-0027 backup to roll back project lifecycle data safely.")
    op.drop_index("ix_budget_reservations_business_agent", table_name="budget_reservations")
    op.drop_column("budget_reservations", "agent_id")
    op.drop_constraint("ck_agents_ai_budget_nonneg", "agents", type_="check")
    op.drop_column("agents", "ai_budget")
    op.drop_index("uq_brief_project_cycle", table_name="briefs")
    op.drop_column("briefs", "cycle_task_ids")
    op.drop_column("briefs", "previous_brief_id")
    op.drop_column("briefs", "cycle")
    op.drop_column("projects", "archived")
