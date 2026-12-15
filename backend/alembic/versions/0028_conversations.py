"""Persist scoped conversations and attribute their calls to the usage ledger."""

import sqlalchemy as sa

from alembic import op
from app.persistence.base import ID_LEN

revision = "0028_conversations"
down_revision = "0027_project_lifecycle"
branch_labels = None
depends_on = None

LEGACY_KINDS = (
    "'task_execution','brief_questions','brief_summary','plan_generation','brief_finalize'"
)


def _usage_check(kinds: str) -> None:
    op.drop_constraint("ck_usage_records_call_kind", "usage_records", type_="check")
    op.create_check_constraint(
        "ck_usage_records_call_kind", "usage_records", f"call_kind IN ({kinds})"
    )


def upgrade() -> None:
    op.create_table(
        "conversations",
        sa.Column("id", sa.String(ID_LEN), primary_key=True),
        sa.Column(
            "business_id",
            sa.String(ID_LEN),
            sa.ForeignKey("businesses.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "user_id",
            sa.String(ID_LEN),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("scope", sa.String(ID_LEN + 8), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("messages", sa.JSON(), nullable=False),
        sa.Column("context", sa.JSON(), nullable=False),
        sa.Column("proposal", sa.JSON()),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.UniqueConstraint("business_id", "user_id", "scope"),
    )
    op.add_column("briefs", sa.Column("conversation_id", sa.String(ID_LEN)))
    op.add_column("briefs", sa.Column("conversation_context", sa.JSON()))
    _usage_check(LEGACY_KINDS + ",'conversation'")


def downgrade() -> None:
    if (
        op.get_bind()
        .execute(
            sa.text(
                "SELECT EXISTS (SELECT 1 FROM conversations) OR EXISTS "
                "(SELECT 1 FROM usage_records WHERE call_kind = 'conversation')"
            )
        )
        .scalar_one()
    ):
        raise RuntimeError("Restore a pre-0028 backup to roll back conversation data safely.")
    _usage_check(LEGACY_KINDS)
    op.drop_column("briefs", "conversation_context")
    op.drop_column("briefs", "conversation_id")
    op.drop_table("conversations")
