"""How far along the way back each return attendance stays open.

Revision ID: 0075
Revises: 0074

trains.attendance_return_valid_until: {opening station code: last station code} on the return train's route, the
way back's counterpart of attendance_valid_until (migration 0025). NULL, or a station without an entry, keeps the
old behaviour: the attendance stays open until the next return attendance station (the last one, to the end of
the return route). Journeys carry the window in their stage list, so nothing already recorded changes.
"""
import sqlalchemy as sa
from alembic import op

revision = "0075"
down_revision = "0074"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("trains") as batch:
        batch.add_column(sa.Column("attendance_return_valid_until", sa.JSON(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("trains") as batch:
        batch.drop_column("attendance_return_valid_until")
