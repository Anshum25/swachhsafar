"""Custom attendance names per train: trains.attendance_stage_names.

Revision ID: 0064
Revises: 0063

(Written as 0061 alongside another 0061, train delete, which reached production first; renumbered to follow 0063.)

Train Master can ask for a number of attendances without choosing stations; the number covers the whole round
trip, half going out with the train (up) and half coming back with its return train (down), the extra one of an
odd number going out. Each attendance can be given its own name, kept here in stage order: a list as long as
attendance_station_count, an empty entry keeping the default name (Source, Enroute 1, ..., Destination; Return
source, Return enroute 1, ..., End). None = every attendance has its default name.
"""
import sqlalchemy as sa
from alembic import op

revision = "0064"
down_revision = "0063"
branch_labels = None
depends_on = None


# Plain ALTER TABLE, never a batch rebuild: on SQLite (the single-PC deployment) rebuilding trains would drop the
# table under the journeys that reference it, which foreign keys refuse (or cascade to its coaches).
def upgrade() -> None:
    op.add_column("trains", sa.Column("attendance_stage_names", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("trains", "attendance_stage_names")
