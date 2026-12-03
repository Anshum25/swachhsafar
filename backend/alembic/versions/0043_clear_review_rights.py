"""Clear office and station rules for the attendance / inspection approval rights.

Revision ID: 0043
Revises: 0042

Records are approved on arrival (0042), so the Role rights page no longer offers "Approve attendance" or
"Approve inspections". The codes still govern smaller things -- marking attendance for other staff, reviewing
enrolments, submitting an inspection without being on the crew -- and a rule left on them would keep acting
with nothing on the page to show it. So the office- and station-level rules are removed: every role has its
standard rights for them again. The defaults themselves (no office, no station) are kept. Not reversed.
"""
import sqlalchemy as sa
from alembic import op

revision = "0043"
down_revision = "0042"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(sa.text(
        "DELETE FROM role_permissions WHERE permission_code IN ('attendance.review', 'inspections.review') "
        "AND (client_id IS NOT NULL OR division_id IS NOT NULL)"))
    # feedback.review stays on the page; approving railway feedback is gone, voiding passenger feedback is not.
    op.execute(sa.text("UPDATE permissions SET description = 'Void passenger feedback' WHERE code = 'feedback.review'"))


def downgrade() -> None:
    pass
