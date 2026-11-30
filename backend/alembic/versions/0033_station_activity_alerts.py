"""Station activity alerts: each station task knows the halt before it.

Revision ID: 0033
Revises: 0032

The crew's phones alert one halt before a garbage/watering station: when GPS puts the train near the previous
halt, else at that halt's planned time. journey_station_tasks gains that halt (code, name, planned date and
times, coordinates from app/data/station_locations.json) and prev_is_task (the previous halt is itself a station
of the same activity, so the alert waits until the train leaves it).

All columns are nullable (prev_is_task defaults to false). Existing tasks are filled by the next refresh of their
journey (the daily timetable sync, or any Train Master change), including tasks that already have records: the
previous halt is informational and does not change which stations a journey has.
"""
import sqlalchemy as sa
from alembic import op

revision = "0033"
down_revision = "0032"
branch_labels = None
depends_on = None

COLUMNS = [
    ("prev_station_code", sa.String(8)),
    ("prev_station_name", sa.String(120)),
    ("prev_planned_date", sa.Date()),
    ("prev_planned_arrival", sa.Time()),
    ("prev_planned_departure", sa.Time()),
    ("prev_latitude", sa.Float()),
    ("prev_longitude", sa.Float()),
]


def upgrade() -> None:
    for name, kind in COLUMNS:
        op.add_column("journey_station_tasks", sa.Column(name, kind, nullable=True))
    op.add_column("journey_station_tasks", sa.Column("prev_is_task", sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade() -> None:
    with op.batch_alter_table("journey_station_tasks") as t:
        t.drop_column("prev_is_task")
        for name, _ in reversed(COLUMNS):
            t.drop_column(name)
