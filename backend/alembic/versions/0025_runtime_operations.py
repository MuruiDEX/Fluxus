"""Persist device consent and generation-bound workspace operations."""

import sqlalchemy as sa

from alembic import op

revision = "0025_runtime_operations"
down_revision = "0024_runtime_devices"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "runtime_bindings",
        sa.Column("business_id", sa.String(128), primary_key=True),
        sa.Column("project_id", sa.String(128), primary_key=True),
        sa.Column(
            "device_id",
            sa.String(128),
            sa.ForeignKey("runtime_devices.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("read_allowed", sa.Boolean(), nullable=False),
        sa.Column("write_allowed", sa.Boolean(), nullable=False),
        sa.ForeignKeyConstraint(
            ["business_id", "project_id"],
            ["projects.business_id", "projects.id"],
            ondelete="CASCADE",
        ),
    )
    op.create_table(
        "runtime_operations",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("business_id", sa.String(128), nullable=False),
        sa.Column("project_id", sa.String(128), nullable=False),
        sa.Column(
            "task_id", sa.String(128), sa.ForeignKey("tasks.id", ondelete="CASCADE"), nullable=False
        ),
        sa.Column("generation", sa.Integer(), nullable=False),
        sa.Column("lease_owner", sa.String(64), nullable=False),
        sa.Column("authorizer_id", sa.String(128), nullable=False),
        sa.Column("device_id", sa.String(128), nullable=False),
        sa.Column("capability", sa.String(40), nullable=False),
        sa.Column("payload", sa.Text(), nullable=False),
        sa.Column("status", sa.String(24), nullable=False),
        sa.Column("result", sa.Text()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_runtime_operations_business_id", "runtime_operations", ["business_id"])
    op.create_index(
        "ix_runtime_operation_delivery",
        "runtime_operations",
        ["business_id", "device_id", "status", "expires_at"],
    )


def downgrade() -> None:
    op.drop_table("runtime_operations")
    op.drop_table("runtime_bindings")
