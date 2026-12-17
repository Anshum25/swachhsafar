"""A right to delete inspection records: inspections.delete.

Revision ID: 0065
Revises: 0064

An inspection taken by mistake (wrong coach, wrong photo) can be deleted, and its slot opens again to be
retaken. Deleting is its own right in Role rights (Coach inspection group), given here to Super Admin and Admin
for every office; an office gives it to other roles (a Manager, say) in Role rights.
"""
import uuid

import sqlalchemy as sa
from alembic import op

revision = "0065"
down_revision = "0064"
branch_labels = None
depends_on = None

CODE = "inspections.delete"


def upgrade() -> None:
    bind = op.get_bind()
    if not bind.scalar(sa.text("SELECT count(*) FROM permissions WHERE code = :c"), {"c": CODE}):
        op.bulk_insert(sa.table("permissions", sa.column("code", sa.String), sa.column("module", sa.String),
                                sa.column("description", sa.String)),
                       [dict(code=CODE, module="inspections",
                             description="Delete inspection records (the slot opens again to be retaken)")])
    grants = sa.table("role_permissions", sa.column("id", sa.Uuid), sa.column("role_id", sa.Integer),
                      sa.column("permission_code", sa.String), sa.column("client_id", sa.Uuid),
                      sa.column("division_id", sa.Uuid), sa.column("effect", sa.String))
    roles = bind.scalars(sa.text("SELECT id FROM roles WHERE code IN ('super_admin', 'admin')")).all()
    granted = set(bind.scalars(sa.select(grants.c.role_id).where(
        grants.c.permission_code == CODE, grants.c.client_id.is_(None), grants.c.division_id.is_(None))))
    rows = [dict(id=uuid.uuid4(), role_id=r, permission_code=CODE, client_id=None, division_id=None, effect="allow")
            for r in roles if r not in granted]
    if rows:
        op.bulk_insert(grants, rows)


def downgrade() -> None:
    bind = op.get_bind()
    bind.execute(sa.text("DELETE FROM role_permissions WHERE permission_code = :c"), {"c": CODE})
    bind.execute(sa.text("DELETE FROM permissions WHERE code = :c"), {"c": CODE})
