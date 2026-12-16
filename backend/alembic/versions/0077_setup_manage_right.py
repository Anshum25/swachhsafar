"""A right of its own for Masters > Stations & trains: setup.manage.

Revision ID: 0077
Revises: 0076

Until now only the Super Admin and an office's Admin could set up an office's stations and trains, a rule fixed in
code, while the menu item showed to anyone with clients.read. Role rights now decides it: setup.manage opens the
section, saves the setup and allows its RailRadar lookups. So nobody loses what they could do, the Super Admin and
Admin roles are given it as their default (the catalog's defaults); other roles get it from Role rights. As in 0065,
rows are inserted only where missing.
"""
import uuid

import sqlalchemy as sa
from alembic import op

revision = "0077"
down_revision = "0076"
branch_labels = None
depends_on = None

CODE = "setup.manage"


def upgrade() -> None:
    bind = op.get_bind()
    if not bind.scalar(sa.text("SELECT count(*) FROM permissions WHERE code = :c"), {"c": CODE}):
        op.bulk_insert(sa.table("permissions", sa.column("code", sa.String), sa.column("module", sa.String),
                                sa.column("description", sa.String)),
                       [dict(code=CODE, module="admin",
                             description="Pick the office's stations and the trains planned from them (Stations & trains)")])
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
