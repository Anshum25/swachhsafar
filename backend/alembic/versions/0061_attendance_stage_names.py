"""Custom attendance names per train: trains.attendance_stage_names.

Revision ID: 0061
Revises: 0060

Train Master can ask for a number of attendances without choosing stations; the number covers the whole round
trip, half going out with the train (up) and half coming back with its return train (down), the extra one of an
odd number going out. Each attendance can be given its own name, kept here in stage order: a list as long as
attendance_station_count, an empty entry keeping the default name (Source, Enroute 1, ..., Destination; Return
source, Return enroute 1, ..., End). None = every attendance has its default name.
"""
import sqlalchemy as sa
from alembic import op

revision = "0061"
down_revision = "0060"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("trains") as batch:
        batch.add_column(sa.Column("attendance_stage_names", sa.JSON(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("trains") as batch:
        batch.drop_column("attendance_stage_names")
