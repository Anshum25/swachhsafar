"""Attendance stations on the way back.

Revision ID: 0040
Revises: 0039

trains.attendance_return_station_codes: the stations of the return train's route that attendance is taken at,
chosen in Train Master next to the outbound ones, so a journey's attendance covers the whole round trip
(services/trains.attendance_plan). NULL = none: the journey's attendance ends with the outbound train, as before.
"""
import sqlalchemy as sa
from alembic import op

revision = "0040"
down_revision = "0039"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("trains", sa.Column("attendance_return_station_codes", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("trains", "attendance_return_station_codes")
