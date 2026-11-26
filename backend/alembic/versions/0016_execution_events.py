"""Add scoped execution observability and indexes for existing human gates."""

import sqlalchemy as sa

from alembic import op

revision = "0016_execution_events"
down_revision = "0015_run_recovery"
branch_labels = None
depends_on = None

_SCOPE = ["business_id", "project_id"]
_ORDER = ["occurred_at", "id"]
_INDEXES = {
    "timeline": [],
    "kind": ["kind"],
    "task": ["task_id"],
    "related": ["related_task_id"],
    "actor": ["actor_agent_id"],
    "recipient": ["recipient_agent_id"],
}


def upgrade() -> None:
    op.create_table(
        "execution_events",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("business_id", sa.String(128), nullable=False),
        sa.Column("project_id", sa.String(128), nullable=False),
        sa.Column("task_id", sa.String(128), nullable=False),
        sa.Column("related_task_id", sa.String(128)),
        sa.Column("approval_id", sa.String(128)),
        sa.Column("actor_agent_id", sa.String(128)),
        sa.Column("recipient_agent_id", sa.String(128)),
        sa.Column("generation", sa.Integer(), nullable=False),
        sa.Column("sequence", sa.Integer(), nullable=False),
        sa.Column("occurred_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("kind", sa.String(32), nullable=False),
        sa.Column("status", sa.String(32), nullable=False),
        sa.Column("call_index", sa.Integer()),
        sa.Column("tool_name", sa.String(80)),
        sa.Column("provider", sa.String(32)),
        sa.Column("model", sa.String(128)),
        sa.ForeignKeyConstraint(
            [*_SCOPE, "task_id"],
            ["tasks.business_id", "tasks.project_id", "tasks.id"],
            ondelete="CASCADE",
            name="fk_execution_events_task",
        ),
        sa.ForeignKeyConstraint(
            [*_SCOPE, "related_task_id"],
            ["tasks.business_id", "tasks.project_id", "tasks.id"],
            ondelete="CASCADE",
            name="fk_execution_events_related_task",
        ),
        sa.CheckConstraint("generation > 0 AND sequence > 0", name="ck_execution_events_sequence"),
        sa.CheckConstraint(
            "kind IN ('task_assignment', 'model_invocation', 'model_outcome', "
            "'tool_invocation', 'tool_outcome', 'agent_handoff', 'result_retrieved')",
            name="ck_execution_events_kind",
        ),
        sa.CheckConstraint(
            "status IN ('assigned', 'started', 'succeeded', 'failed', "
            "'unknown', 'pending_approval', 'retrieved')",
            name="ck_execution_events_status",
        ),
    )
    for suffix, columns in _INDEXES.items():
        op.create_index(
            f"ix_execution_events_{suffix}", "execution_events", [*_SCOPE, *columns, *_ORDER]
        )
    op.create_index(
        "ix_approvals_observation_requested", "approvals", [*_SCOPE, "created_at", "id"]
    )
    op.create_index(
        "ix_approvals_observation_decided",
        "approvals",
        [*_SCOPE, "updated_at", "id"],
        postgresql_where=sa.text("status IN ('approved', 'rejected')"),
    )
    op.create_index(
        "ix_tasks_observation_blocked",
        "tasks",
        [*_SCOPE, "id"],
        postgresql_where=sa.text("status IN ('waiting_approval', 'waiting_assets')"),
    )


def downgrade() -> None:
    op.drop_index("ix_tasks_observation_blocked", table_name="tasks")
    op.drop_index("ix_approvals_observation_decided", table_name="approvals")
    op.drop_index("ix_approvals_observation_requested", table_name="approvals")
    op.drop_table("execution_events")
