"""BrainEntry — persistent company memory row (contract §1).

Category is VARCHAR + CHECK over frozen BrainCategory literals.
`updated_label` is a contract display string ("2h ago"), stored verbatim;
server-side recency always comes from `updated_at`.
Provenance (`source_type`, `source_project_id`, `source_brief_id`) is nullable
so pre-0020 rows stay honest instead of fabricating origin metadata.
"""

from sqlalchemy import CheckConstraint, ForeignKey, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.persistence.base import ID_LEN, Base, BusinessScopedMixin, IdMixin, TimestampMixin
from app.persistence.enums import BrainCategory, BrainSourceType, check_values, literal_check


def _nullable_source_check() -> CheckConstraint:
    allowed = ", ".join(repr(v) for v in check_values(BrainSourceType))
    return CheckConstraint(
        f"source_type IS NULL OR source_type IN ({allowed})",
        name="ck_brain_entries_source_type",
    )


class BrainEntry(BusinessScopedMixin, IdMixin, TimestampMixin, Base):
    __tablename__ = "brain_entries"
    __table_args__ = (
        literal_check("category", BrainCategory, "ck_brain_entries_category"),
        _nullable_source_check(),
    )

    business_id: Mapped[str] = mapped_column(
        String(ID_LEN), ForeignKey("businesses.id", ondelete="CASCADE"), index=True
    )
    category: Mapped[str] = mapped_column(String(32))
    title: Mapped[str] = mapped_column(String(300))
    body: Mapped[str] = mapped_column(Text, default="")
    updated_label: Mapped[str] = mapped_column(String(64), default="")
    source_type: Mapped[str | None] = mapped_column(String(32), nullable=True)
    source_project_id: Mapped[str | None] = mapped_column(
        String(ID_LEN), ForeignKey("projects.id", ondelete="SET NULL"), nullable=True, index=True
    )
    source_brief_id: Mapped[str | None] = mapped_column(
        String(ID_LEN), ForeignKey("briefs.id", ondelete="SET NULL"), nullable=True
    )
