"""Attendance, inspections and railway feedback are approved on arrival.

Revision ID: 0043
Revises: 0042

Nobody verifies or rejects these records any more: the server saves each one as verified when it arrives
(services/attendance, inspections, feedback). The ones still waiting ('submitted') are approved here, dated
when they reached the server; ones already reviewed keep their review. Not reversed: which were approved here
is not recorded apart from verified_by_id staying empty, as for every auto-approved record.
"""
import sqlalchemy as sa
from alembic import op

revision = "0043"
down_revision = "0042"
branch_labels = None
depends_on = None


def upgrade() -> None:
    for table in ("attendance", "inspections", "railway_feedback"):
        op.execute(sa.text(f"UPDATE {table} SET verification_status = 'verified', "
                           "verified_at = COALESCE(verified_at, server_timestamp) WHERE verification_status = 'submitted'"))


def downgrade() -> None:
    pass
