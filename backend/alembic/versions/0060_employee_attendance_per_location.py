"""Employee attendance: a check-in and check-out per work location per day.

Revision ID: 0060
Revises: 0059

An employee given two work locations (a morning at one office, an afternoon at another) checks in and out at each:
employee_attendance becomes one row per employee per location per working day. The unique rule (user_id, work_date)
becomes (user_id, location_id, work_date). Only one check-in is open at a time (app/services/employee_attendance.py).

Downgrade refuses while an employee has more than one row on a day: the older rule cannot hold them.
"""
import sqlalchemy as sa
from alembic import op

revision = "0060"
down_revision = "0059"
branch_labels = None
depends_on = None

OLD = "uq_employee_attendance_user_id_work_date"
NEW = "uq_employee_attendance_user_id_location_id_work_date"


def upgrade() -> None:
    with op.batch_alter_table("employee_attendance") as batch:
        batch.drop_constraint(OLD, type_="unique")
        batch.create_unique_constraint(NEW, ["user_id", "location_id", "work_date"])


def downgrade() -> None:
    bind = op.get_bind()
    if bind.scalar(sa.text("SELECT count(*) FROM (SELECT user_id, work_date FROM employee_attendance "
                           "GROUP BY user_id, work_date HAVING count(*) > 1) AS many")):
        raise RuntimeError("employees have checked in at more than one location on a day: remove those rows before downgrading")
    with op.batch_alter_table("employee_attendance") as batch:
        batch.drop_constraint(NEW, type_="unique")
        batch.create_unique_constraint(OLD, ["user_id", "work_date"])
