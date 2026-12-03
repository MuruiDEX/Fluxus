"""0020 Business Brain provenance columns.

Additive only: nullable `source_type`, `source_project_id`, and `source_brief_id`
columns on `brain_entries`. Existing rows retain NULL provenance so historical
origin is never fabricated.
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0020_brain_provenance"
down_revision: str | None = "0019_run_extra_slots"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("brain_entries", sa.Column("source_type", sa.String(32), nullable=True))
    op.add_column(
        "brain_entries",
        sa.Column(
            "source_project_id",
            sa.String(128),
            sa.ForeignKey("projects.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    op.add_column(
        "brain_entries",
        sa.Column(
            "source_brief_id",
            sa.String(128),
            sa.ForeignKey("briefs.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    op.create_index(
        op.f("ix_brain_entries_source_project_id"),
        "brain_entries",
        ["source_project_id"],
        unique=False,
    )
    op.create_check_constraint(
        "ck_brain_entries_source_type",
        "brain_entries",
        "source_type IS NULL OR source_type IN ('manual', 'project_learning')",
    )


def downgrade() -> None:
    op.drop_constraint("ck_brain_entries_source_type", "brain_entries", type_="check")
    op.drop_index(op.f("ix_brain_entries_source_project_id"), table_name="brain_entries")
    op.drop_column("brain_entries", "source_brief_id")
    op.drop_column("brain_entries", "source_project_id")
    op.drop_column("brain_entries", "source_type")
