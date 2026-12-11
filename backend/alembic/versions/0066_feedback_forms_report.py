"""A report right for Feedback forms (official format): reports.feedback_forms.

Revision ID: 0066
Revises: 0065

The report prints each passenger or railway feedback on the railway's paper form (AC S4, NAC TS-13, Vande
Bharat TS-12, SMC S2). It is being tried out, so only the Super Admin is given it here; Role rights > Reports gives
it to other roles when it is ready for them. As in 0053, rows are inserted only where missing.
"""
import uuid

import sqlalchemy as sa
from alembic import op

revision = "0066"
down_revision = "0065"
branch_labels = None
depends_on = None

CODE = "reports.feedback_forms"


def upgrade() -> None:
    bind = op.get_bind()
    if not bind.scalar(sa.text("SELECT count(*) FROM permissions WHERE code = :c"), {"c": CODE}):
        op.bulk_insert(sa.table("permissions", sa.column("code", sa.String), sa.column("module", sa.String),
                                sa.column("description", sa.String)),
                       [dict(code=CODE, module="reports", description="Feedback forms (official format) report")])
    grants = sa.table("role_permissions", sa.column("id", sa.Uuid), sa.column("role_id", sa.Integer),
                      sa.column("permission_code", sa.String), sa.column("client_id", sa.Uuid),
                      sa.column("division_id", sa.Uuid), sa.column("effect", sa.String))
    roles = bind.scalars(sa.text("SELECT id FROM roles WHERE code = 'super_admin'")).all()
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
