"""A right of its own for Masters > Feedback forms: feedback_forms.manage.

Revision ID: 0074
Revises: 0073

Until now the office's paper forms were saved by whoever held report_header.manage, and the Masters section showed
to anyone with the report (reports.feedback_forms). The two are now apart: reports.feedback_forms prints the report,
feedback_forms.manage words the forms and assigns them, so a role can be given the report without the forms page.
The new right sits in the feedback_forms module, so it shows only in offices given that module. So nobody loses
what they could do, every report_header.manage grant (default, office and station) is copied to it.
"""
import uuid

import sqlalchemy as sa
from alembic import op

revision = "0074"
down_revision = "0073"
branch_labels = None
depends_on = None

CODE = "feedback_forms.manage"
FROM = "report_header.manage"


def upgrade() -> None:
    bind = op.get_bind()
    if not bind.scalar(sa.text("SELECT count(*) FROM permissions WHERE code = :c"), {"c": CODE}):
        op.bulk_insert(sa.table("permissions", sa.column("code", sa.String), sa.column("module", sa.String),
                                sa.column("description", sa.String)),
                       [dict(code=CODE, module="feedback_forms",
                             description="Word the office's paper feedback forms and choose where each is used")])
    grants = sa.table("role_permissions", sa.column("id", sa.Uuid), sa.column("role_id", sa.Integer),
                      sa.column("permission_code", sa.String), sa.column("client_id", sa.Uuid),
                      sa.column("division_id", sa.Uuid), sa.column("effect", sa.String))
    have = {(r, c, d) for r, c, d in bind.execute(sa.select(grants.c.role_id, grants.c.client_id, grants.c.division_id)
                                                  .where(grants.c.permission_code == CODE))}
    rows = [dict(id=uuid.uuid4(), role_id=r, permission_code=CODE, client_id=c, division_id=d, effect=e)
            for r, c, d, e in bind.execute(sa.select(grants.c.role_id, grants.c.client_id, grants.c.division_id,
                                                     grants.c.effect).where(grants.c.permission_code == FROM))
            if (r, c, d) not in have]
    if rows:
        op.bulk_insert(grants, rows)


def downgrade() -> None:
    bind = op.get_bind()
    bind.execute(sa.text("DELETE FROM role_permissions WHERE permission_code = :c"), {"c": CODE})
    bind.execute(sa.text("DELETE FROM permissions WHERE code = :c"), {"c": CODE})
