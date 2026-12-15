"""Exact-attempt device delivery and independent project consent."""

from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, ForeignKeyConstraint, Index, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.persistence.base import Base


class RuntimeBinding(Base):
    __tablename__ = "runtime_bindings"
    __table_args__ = (
        ForeignKeyConstraint(
            ["business_id", "project_id"],
            ["projects.business_id", "projects.id"],
            ondelete="CASCADE",
        ),
    )

    business_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    project_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    device_id: Mapped[str] = mapped_column(ForeignKey("runtime_devices.id", ondelete="CASCADE"))
    read_allowed: Mapped[bool]
    write_allowed: Mapped[bool]


class RuntimeOperation(Base):
    __tablename__ = "runtime_operations"
    __table_args__ = (
        Index("ix_runtime_operation_delivery", "business_id", "device_id", "status", "expires_at"),
    )

    id: Mapped[str] = mapped_column(String(128), primary_key=True)
    business_id: Mapped[str] = mapped_column(String(128), index=True)
    project_id: Mapped[str] = mapped_column(String(128))
    task_id: Mapped[str] = mapped_column(ForeignKey("tasks.id", ondelete="CASCADE"))
    generation: Mapped[int]
    lease_owner: Mapped[str] = mapped_column(String(64))
    started_by: Mapped[str | None] = mapped_column(String(128))
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    authorizer_id: Mapped[str] = mapped_column(String(128))
    device_id: Mapped[str] = mapped_column(String(128))
    capability: Mapped[str] = mapped_column(String(40))
    payload: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(24))
    result: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
