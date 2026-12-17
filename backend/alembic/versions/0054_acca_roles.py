"""The ACCA and ACCA-CUM-Supervisor roles.

Revision ID: 0054
Revises: 0053

Role 8 "ACCA" (AC coach attendant) works as a Janitor does and role 9 "ACCA-CUM-Supervisor" as a Supervisor/EHK
(catalog.SUPERVISOR_ROLES). Each starts with a copy of that role's rights as they are now, the rules set for an office
or a station included; from then on Role rights changes them on their own. No user's role changes.

Downgrade removes both. It refuses while a user or a journey's staff list holds one of them.
"""
import uuid

import sqlalchemy as sa
from alembic import op

revision = "0054"
down_revision = "0053"
branch_labels = None
depends_on = None

# id, code, name, level, the role whose rights it starts with
ROLES = [(8, "acca", "ACCA", 5, 5), (9, "acca_supervisor", "ACCA-CUM-Supervisor", 4, 4)]


def upgrade() -> None:
    bind = op.get_bind()
    roles = sa.table("roles", sa.column("id", sa.Integer), sa.column("code", sa.String), sa.column("name", sa.String),
                     sa.column("level", sa.Integer))
    op.bulk_insert(roles, [dict(id=i, code=code, name=name, level=level) for i, code, name, level, _ in ROLES])
    scope = ("permission_code", "client_id", "division_kind", "division_id", "effect")
    grants = sa.table("role_permissions", sa.column("id", sa.Uuid), sa.column("role_id", sa.Integer),
                      sa.column("permission_code", sa.String), sa.column("client_id", sa.Uuid), sa.column("division_kind", sa.String),
                      sa.column("division_id", sa.Uuid), sa.column("effect", sa.String))
    for role_id, *_, like in ROLES:
        rows = bind.execute(sa.select(*(grants.c[c] for c in scope)).where(grants.c.role_id == like)).mappings().all()
        if rows:
            op.bulk_insert(grants, [dict(r, id=uuid.uuid4(), role_id=role_id) for r in rows])


def downgrade() -> None:
    bind = op.get_bind()
    for table in ("users", "staff_allocations"):
        if bind.scalar(sa.text(f"SELECT count(*) FROM {table} WHERE role_id IN (8, 9)")):
            raise RuntimeError(f"{table} still holds ACCA or ACCA-CUM-Supervisor: give them another role before downgrading")
    bind.execute(sa.text("DELETE FROM role_permissions WHERE role_id IN (8, 9)"))
    bind.execute(sa.text("DELETE FROM roles WHERE id IN (8, 9)"))
