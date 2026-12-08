"""A right for each report of the Reports page.

Revision ID: 0053
Revises: 0052

Role rights had one right for every report (reports.read). Each report now has its own, so an office or a station
can be given only some of them. Every role is allowed every report by default and reports.read stays the switch for
the page (a role without it sees none of them), so nobody gains or loses a report on upgrade.

As in 0011, rows are inserted only where missing: 0002 seeds the live catalog on a new database.
"""
import uuid

import sqlalchemy as sa
from alembic import op

revision = "0053"
down_revision = "0052"
branch_labels = None
depends_on = None

REPORTS = {
    "reports.attendance_summary": "Attendance summary report",
    "reports.journey_full": "Full journey report",
    "reports.passenger_feedback": "Passenger feedback report",
    "reports.railway_feedback": "Railway feedback report",
    "reports.inspection_list": "Inspection list report",
    "reports.psi_statement": "PSI statement report",
    "reports.journey_summary": "Journey summary report",
    "reports.inspections": "Inspections report",
    "reports.psi": "PSI report",
    "reports.verification": "PNR / OTP report",
    "reports.timetables": "Timetables report",
    "reports.complaints": "Complaints report",
    "reports.inventory": "Inventory report",
    "reports.station_activities": "Station activities report",
}


def upgrade() -> None:
    bind = op.get_bind()
    perms = sa.table("permissions", sa.column("code", sa.String), sa.column("module", sa.String), sa.column("description", sa.String))
    have = set(bind.scalars(sa.select(perms.c.code)))
    missing = [dict(code=c, module="reports", description=d) for c, d in REPORTS.items() if c not in have]
    if missing:
        op.bulk_insert(perms, missing)
    grants = sa.table("role_permissions", sa.column("id", sa.Uuid), sa.column("role_id", sa.Integer),
                      sa.column("permission_code", sa.String), sa.column("client_id", sa.Uuid),
                      sa.column("division_id", sa.Uuid), sa.column("effect", sa.String))
    granted = set(bind.execute(sa.select(grants.c.role_id, grants.c.permission_code).where(
        grants.c.permission_code.in_(list(REPORTS)), grants.c.client_id.is_(None), grants.c.division_id.is_(None))).tuples())
    roles = bind.scalars(sa.text("SELECT id FROM roles")).all()
    rows = [dict(id=uuid.uuid4(), role_id=r, permission_code=c, client_id=None, division_id=None, effect="allow")
            for r in roles for c in REPORTS if (r, c) not in granted]
    if rows:
        op.bulk_insert(grants, rows)


def downgrade() -> None:
    bind = op.get_bind()
    for table, column in (("role_permissions", "permission_code"), ("permissions", "code")):
        bind.execute(sa.text(f"DELETE FROM {table} WHERE {column} IN :codes").bindparams(
            sa.bindparam("codes", list(REPORTS), expanding=True)))
