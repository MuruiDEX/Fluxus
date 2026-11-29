"""Record fenced attempt endings. Legacy reservations retain NULL evidence."""

import sqlalchemy as sa

from alembic import op

revision = "0018_attempt_end"
down_revision = "0017_parallel_slot"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("budget_reservations", sa.Column("failure_code", sa.String(32)))
    op.add_column("budget_reservations", sa.Column("attempt_end", sa.String(16)))
    op.add_column("budget_reservations", sa.Column("attempt_ended_at", sa.DateTime(timezone=True)))
    op.create_check_constraint(
        "ck_reservation_attempt_end", "budget_reservations",
        "(attempt_end IS NULL AND attempt_ended_at IS NULL) OR "
        "(attempt_end IS NOT NULL AND "
        "attempt_end IN ('completed','failed','reverted','lease_expired') "
        "AND attempt_ended_at IS NOT NULL AND execution_generation IS NOT NULL)",
    )


def downgrade() -> None:
    op.execute("LOCK TABLE budget_reservations IN ACCESS EXCLUSIVE MODE")
    if op.get_bind().scalar(sa.text(
        "SELECT EXISTS (SELECT 1 FROM budget_reservations "
        "WHERE attempt_end IS NOT NULL OR failure_code IS NOT NULL)"
    )):
        raise RuntimeError("Preserve recorded attempt history. Roll back only to 0018.")
    op.drop_constraint("ck_reservation_attempt_end", "budget_reservations", type_="check")
    op.drop_column("budget_reservations", "attempt_ended_at")
    op.drop_column("budget_reservations", "attempt_end")
    op.drop_column("budget_reservations", "failure_code")
