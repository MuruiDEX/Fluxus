from datetime import datetime

from sqlalchemy import DateTime, ForeignKeyConstraint, Index, String
from sqlalchemy.orm import Mapped, mapped_column

from app.persistence.base import Base


class RuntimeDevice(Base):
    __tablename__ = "runtime_devices"
    __table_args__ = (
        ForeignKeyConstraint(
            ["user_id", "business_id"],
            ["memberships.user_id", "memberships.business_id"],
            ondelete="CASCADE",
        ),
        Index("ix_runtime_devices_owner", "business_id", "user_id"),
    )

    id: Mapped[str] = mapped_column(String(128), primary_key=True)
    business_id: Mapped[str] = mapped_column(String(128))
    user_id: Mapped[str] = mapped_column(String(128))
    proof_digest: Mapped[str] = mapped_column(String(64))
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
