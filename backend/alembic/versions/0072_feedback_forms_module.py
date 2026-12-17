"""Feedback forms (official format) becomes an office module: feedback_forms.

Revision ID: 0072
Revises: 0071

Reports > Feedback forms prints feedback on the railway's paper pages (S4, TS-13, TS-12), which only some offices
use. Its right, reports.feedback_forms, moves from the reports module to its own, ticked per office in Masters >
Clients & Credits; unlike the other modules it applies to the Super Admin too (SUPER_ADMIN_GATED_MODULES), so the
report shows in no other office. It is given to OFF-003 (SMC) here, the office it was made for.
"""
import json

import sqlalchemy as sa
from alembic import op

revision = "0072"
down_revision = "0071"
branch_labels = None
depends_on = None

CODE = "reports.feedback_forms"
MODULE = "feedback_forms"
OFFICES = ("OFF-003",)


def _modules(raw) -> list:
    if raw is None:
        return []
    return list(json.loads(raw) if isinstance(raw, str) else raw)


def _set_module(present: bool) -> None:
    bind = op.get_bind()
    clients = sa.table("clients", sa.column("id", sa.Uuid), sa.column("office_id", sa.String),
                       sa.column("enabled_modules", sa.JSON))
    query = sa.select(clients.c.id, clients.c.enabled_modules)
    if present:
        query = query.where(clients.c.office_id.in_(OFFICES))
    for cid, raw in bind.execute(query).all():
        mods = [m for m in _modules(raw) if m != MODULE] + ([MODULE] if present else [])
        if mods != _modules(raw):
            bind.execute(clients.update().where(clients.c.id == cid).values(enabled_modules=mods))


def upgrade() -> None:
    op.execute(sa.text("UPDATE permissions SET module = :m WHERE code = :c").bindparams(m=MODULE, c=CODE))
    _set_module(True)


def downgrade() -> None:
    _set_module(False)
    op.execute(sa.text("UPDATE permissions SET module = 'reports' WHERE code = :c").bindparams(c=CODE))
