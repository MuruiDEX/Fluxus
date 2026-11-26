"""Allowlisted metadata captured at an executor boundary."""

from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKeyConstraint, Index, String
from sqlalchemy.orm import Mapped, mapped_column

from app.persistence.base import ID_LEN, Base, IdMixin


class ExecutionEvent(IdMixin, Base):
    __tablename__ = "execution_events"
    __table_args__ = (
        ForeignKeyConstraint(
            ["business_id", "project_id", "task_id"],
            ["tasks.business_id", "tasks.project_id", "tasks.id"],
            ondelete="CASCADE",
            name="fk_execution_events_task",
        ),
        ForeignKeyConstraint(
            ["business_id", "project_id", "related_task_id"],
            ["tasks.business_id", "tasks.project_id", "tasks.id"],
            ondelete="CASCADE",
            name="fk_execution_events_related_task",
        ),
        CheckConstraint("generation > 0 AND sequence > 0", name="ck_execution_events_sequence"),
        CheckConstraint(
            "kind IN ('task_assignment', 'model_invocation', 'model_outcome', "
            "'tool_invocation', 'tool_outcome', 'agent_handoff', 'result_retrieved')",
            name="ck_execution_events_kind",
        ),
        CheckConstraint(
            "status IN ('assigned', 'started', 'succeeded', 'failed', "
            "'unknown', 'pending_approval', 'retrieved')",
            name="ck_execution_events_status",
        ),
        Index("ix_execution_events_timeline", "business_id", "project_id", "occurred_at", "id"),
        Index(
            "ix_execution_events_kind",
            "business_id",
            "project_id",
            "kind",
            "occurred_at",
            "id",
        ),
        Index(
            "ix_execution_events_task", "business_id", "project_id", "task_id", "occurred_at", "id"
        ),
        Index(
            "ix_execution_events_related",
            "business_id",
            "project_id",
            "related_task_id",
            "occurred_at",
            "id",
        ),
        Index(
            "ix_execution_events_actor",
            "business_id",
            "project_id",
            "actor_agent_id",
            "occurred_at",
            "id",
        ),
        Index(
            "ix_execution_events_recipient",
            "business_id",
            "project_id",
            "recipient_agent_id",
            "occurred_at",
            "id",
        ),
    )

    business_id: Mapped[str] = mapped_column(String(ID_LEN))
    project_id: Mapped[str] = mapped_column(String(ID_LEN))
    task_id: Mapped[str] = mapped_column(String(ID_LEN))
    related_task_id: Mapped[str | None] = mapped_column(String(ID_LEN))
    approval_id: Mapped[str | None] = mapped_column(String(ID_LEN))
    actor_agent_id: Mapped[str | None] = mapped_column(String(ID_LEN))
    recipient_agent_id: Mapped[str | None] = mapped_column(String(ID_LEN))
    generation: Mapped[int]
    sequence: Mapped[int]
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    kind: Mapped[str] = mapped_column(String(32))
    status: Mapped[str] = mapped_column(String(32))
    call_index: Mapped[int | None]
    tool_name: Mapped[str | None] = mapped_column(String(80))
    provider: Mapped[str | None] = mapped_column(String(32))
    model: Mapped[str | None] = mapped_column(String(128))
