"""A right of its own for the report header: report_header.manage.

Revision ID: 0051
Revises: 0050

The report header (the text printed at the top of downloaded reports) was saved with the division policy and so
needed policies.manage. It now has its own right in the Master data group of Role rights, so a role can be let
edit the header without changing the division's working rules. Every grant of policies.manage (global, office,
station) is copied to the new right, so nobody gains or loses the header on upgrade.
"""
import uuid

import sqlalchemy as sa
from alembic import op

revision = "0051"
down_revision = "0050"
branch_labels = None
depends_on = None

CODE = "report_header.manage"


def upgrade() -> None:
    bind = op.get_bind()
    if not bind.scalar(sa.text("SELECT count(*) FROM permissions WHERE code = :c"), {"c": CODE}):
        op.bulk_insert(sa.table("permissions", sa.column("code", sa.String), sa.column("module", sa.String),
                                sa.column("description", sa.String)),
                       [dict(code=CODE, module="masters", description="Edit the report header printed on downloaded reports")])
    grants = sa.table("role_permissions", sa.column("id", sa.Uuid), sa.column("role_id", sa.Integer),
                      sa.column("permission_code", sa.String), sa.column("client_id", sa.Uuid),
                      sa.column("division_kind", sa.String), sa.column("division_id", sa.Uuid), sa.column("effect", sa.String))
    rows = bind.execute(sa.select(grants.c.role_id, grants.c.client_id, grants.c.division_kind, grants.c.division_id,
                                  grants.c.effect).where(grants.c.permission_code == "policies.manage")).all()
    have = set(bind.execute(sa.select(grants.c.role_id, grants.c.client_id, grants.c.division_kind, grants.c.division_id)
                            .where(grants.c.permission_code == CODE)).all())
    new = [dict(id=uuid.uuid4(), role_id=r.role_id, permission_code=CODE, client_id=r.client_id,
                division_kind=r.division_kind, division_id=r.division_id, effect=r.effect)
           for r in rows if (r.role_id, r.client_id, r.division_kind, r.division_id) not in have]
    if new:
        bind.execute(grants.insert(), new)


def downgrade() -> None:
    bind = op.get_bind()
    bind.execute(sa.text("DELETE FROM role_permissions WHERE permission_code = :c"), {"c": CODE})
    bind.execute(sa.text("DELETE FROM permissions WHERE code = :c"), {"c": CODE})
