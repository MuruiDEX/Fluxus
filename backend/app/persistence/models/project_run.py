"""Persisted authorization and control state for a single project run."""

from datetime import datetime
from enum import StrEnum

from sqlalchemy import CheckConstraint, DateTime, ForeignKeyConstraint, Index, String, text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.persistence.base import ID_LEN, Base, IdMixin, TimestampMixin
from app.persistence.enums import literal_check


class RunState(StrEnum):
    RUNNING = "running"
    WAITING_APPROVAL = "waiting_approval"
    PAUSED = "paused"
    NEEDS_ATTENTION = "needs_attention"
    COMPLETED = "completed"
    CANCELLED = "cancelled"


class ProjectRun(IdMixin, TimestampMixin, Base):
    __tablename__ = "project_runs"
    __table_args__ = (
        ForeignKeyConstraint(
            ["business_id", "project_id"],
            ["projects.business_id", "projects.id"],
            ondelete="CASCADE",
            name="fk_project_runs_project",
        ),
        ForeignKeyConstraint(
            ["business_id", "project_id", "active_task_id"],
            ["tasks.business_id", "tasks.project_id", "tasks.id"],
            name="fk_project_runs_active_task",
        ),
        Index("uq_project_runs_project", "business_id", "project_id", unique=True),
        Index(
            "ix_project_runs_due",
            "next_check_at",
            postgresql_where=text("next_check_at IS NOT NULL"),
        ),
        literal_check("state", RunState, "ck_project_runs_state"),
        CheckConstraint("version >= 1", name="ck_project_runs_version"),
        CheckConstraint(
            "(active_task_id IS NULL) = (active_task_generation IS NULL) "
            "AND (active_task_generation IS NULL OR active_task_generation > 0)",
            name="ck_project_runs_active_task",
        ),
        ForeignKeyConstraint(
            ["business_id", "project_id", "retry_task_id"],
            ["tasks.business_id", "tasks.project_id", "tasks.id"],
            name="fk_project_runs_retry_task",
        ),
        CheckConstraint(
            "(retry_task_id IS NULL) = (retry_task_generation IS NULL) "
            "AND (retry_task_generation IS NULL OR retry_task_generation >= 0) "
            "AND (retry_task_id IS NULL OR active_task_id IS NULL)",
            name="ck_project_runs_retry_task",
        ),
        CheckConstraint(
            "recovered_task_generation IS NULL OR "
            "(active_task_generation IS NOT NULL "
            "AND recovered_task_generation = active_task_generation + 1)",
            name="ck_project_runs_recovered_generation",
        ),
        ForeignKeyConstraint(
            ["business_id", "project_id", "second_task_id"],
            ["tasks.business_id", "tasks.project_id", "tasks.id"],
            name="fk_project_runs_second_task",
        ),
        CheckConstraint(
            "(second_task_id IS NULL) = (second_task_generation IS NULL) AND "
            "(second_task_id IS NULL OR (active_task_id IS NOT NULL AND "
            "second_task_id <> active_task_id AND second_task_generation > 0)) AND "
            "(second_recovered_generation IS NULL OR (second_task_generation IS NOT NULL "
            "AND second_recovered_generation = second_task_generation + 1))",
            name="ck_project_runs_second_task",
        ),
    )

    business_id: Mapped[str] = mapped_column(String(ID_LEN))
    project_id: Mapped[str] = mapped_column(String(ID_LEN))
    # Keep the historical identity even after membership or account deletion.
    authorizing_user_id: Mapped[str] = mapped_column(String(ID_LEN))
    state: Mapped[str] = mapped_column(String(32))
    version: Mapped[int]
    reason_code: Mapped[str | None] = mapped_column(String(64))
    blocker_id: Mapped[str | None] = mapped_column(String(ID_LEN))
    active_task_id: Mapped[str | None] = mapped_column(String(ID_LEN))
    active_task_generation: Mapped[int | None]
    recovered_task_generation: Mapped[int | None]
    second_task_id: Mapped[str | None] = mapped_column(String(ID_LEN))
    second_task_generation: Mapped[int | None]
    second_recovered_generation: Mapped[int | None]
    retry_task_id: Mapped[str | None] = mapped_column(String(ID_LEN))
    retry_task_generation: Mapped[int | None]
    next_check_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    extra_slots: Mapped[list["RunExtraSlot"]] = relationship(
        cascade="all, delete-orphan", lazy="selectin", order_by="RunExtraSlot.task_id",
    )

    def active_attempts(self) -> dict[str, int]:
        attempts = {}
        if self.active_task_id is not None:
            attempts[self.active_task_id] = self.active_task_generation
        if self.second_task_id is not None:
            attempts[self.second_task_id] = self.second_task_generation
        attempts.update((slot.task_id, slot.generation) for slot in self.extra_slots)
        return attempts

    def admit_attempt(self, task_id: str, generation: int) -> None:
        if task_id in self.active_attempts():
            raise ValueError("Task already admitted")
        if self.active_task_id is None:
            self.active_task_id, self.active_task_generation = task_id, generation
        elif self.second_task_id is None:
            self.second_task_id, self.second_task_generation = task_id, generation
        else:
            self.extra_slots.append(RunExtraSlot(task_id=task_id, generation=generation))

    def release_attempt(self, task_id: str) -> None:
        if task_id == self.active_task_id:
            # Keep the original API pointer populated throughout drain.
            self.active_task_id = self.second_task_id
            self.active_task_generation = self.second_task_generation
            self.recovered_task_generation = self.second_recovered_generation
        elif task_id != self.second_task_id:
            slot = self.extra_slot(task_id)
            self.extra_slots.remove(slot)
            return
        if self.extra_slots:
            slot = self.extra_slots.pop(0)
            self.second_task_id = slot.task_id
            self.second_task_generation = slot.generation
            self.second_recovered_generation = slot.recovered_generation
            return
        self.second_task_id = self.second_task_generation = self.second_recovered_generation = None

    def extra_slot(self, task_id: str) -> "RunExtraSlot":
        return next(slot for slot in self.extra_slots if slot.task_id == task_id)


class RunExtraSlot(Base):
    """Outstanding managed attempts beyond the two compatibility slots."""

    __tablename__ = "run_extra_slots"
    __table_args__ = (
        ForeignKeyConstraint(
            ["business_id", "project_id"], ["project_runs.business_id", "project_runs.project_id"],
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["business_id", "project_id", "task_id"],
            ["tasks.business_id", "tasks.project_id", "tasks.id"],
        ),
        CheckConstraint("generation > 0 AND (recovered_generation IS NULL "
                        "OR recovered_generation = generation + 1)"),
    )
    business_id: Mapped[str] = mapped_column(String(ID_LEN), primary_key=True)
    project_id: Mapped[str] = mapped_column(String(ID_LEN), primary_key=True)
    task_id: Mapped[str] = mapped_column(String(ID_LEN), primary_key=True)
    generation: Mapped[int]
    recovered_generation: Mapped[int | None]
