"""Multi-station users and the Division Manager role.

Revision ID: 0039
Revises: 0038

user_divisions: further stations an employee works in besides the home one (users.division_id, unchanged).
Nothing is backfilled: every existing user keeps exactly their home station, so single-station users behave as
before. Role 7 "Division Manager" ranks between Admin and Manager; its global grants start as Manager's
(catalog.DIVISION_MANAGER_GRANTS), and office Admins tune them in Role rights.

Downgrade drops the table and the role. It refuses while any user still holds role 7: reassign them first.
"""
import uuid

import sqlalchemy as sa
from alembic import op

revision = "0039"
down_revision = "0038"
branch_labels = None
depends_on = None

ROLE_ID = 7


def upgrade() -> None:
    from app.security.catalog import DIVISION_MANAGER_GRANTS

    op.create_table(
        "user_divisions",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("division_id", sa.Uuid(), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("assigned_by_id", sa.Uuid(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name=op.f("fk_user_divisions_user_id_users"), ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["division_id"], ["divisions.id"], name=op.f("fk_user_divisions_division_id_divisions")),
        sa.ForeignKeyConstraint(["assigned_by_id"], ["users.id"], name=op.f("fk_user_divisions_assigned_by_id_users")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_user_divisions")),
        sa.UniqueConstraint("user_id", "division_id", name="uq_user_divisions_user_id"),
    )
    op.create_index(op.f("ix_user_divisions_user_id"), "user_divisions", ["user_id"])
    op.create_index(op.f("ix_user_divisions_division_id"), "user_divisions", ["division_id"])
    op.create_index(op.f("ix_user_divisions_updated_at"), "user_divisions", ["updated_at"])

    bind = op.get_bind()
    roles = sa.table("roles", sa.column("id", sa.Integer), sa.column("code", sa.String), sa.column("name", sa.String),
                     sa.column("level", sa.Integer))
    op.bulk_insert(roles, [dict(id=ROLE_ID, code="division_manager", name="Division Manager", level=3)])
    known = set(bind.scalars(sa.text("SELECT code FROM permissions")))
    grants = sa.table("role_permissions", sa.column("id", sa.Uuid), sa.column("role_id", sa.Integer),
                      sa.column("permission_code", sa.String), sa.column("effect", sa.String))
    op.bulk_insert(grants, [dict(id=uuid.uuid4(), role_id=ROLE_ID, permission_code=c, effect="allow")
                            for c in sorted(DIVISION_MANAGER_GRANTS) if c in known])


def downgrade() -> None:
    bind = op.get_bind()
    if bind.scalar(sa.text("SELECT count(*) FROM users WHERE role_id = :r"), {"r": ROLE_ID}):
        raise RuntimeError("Some users are Division Managers: give them another role before downgrading")
    bind.execute(sa.text("DELETE FROM role_permissions WHERE role_id = :r"), {"r": ROLE_ID})
    bind.execute(sa.text("DELETE FROM roles WHERE id = :r"), {"r": ROLE_ID})
    op.drop_table("user_divisions")
