"""Emergency stations: the crew may add a halt of the journey's route to its garbage/watering list.

Revision ID: 0035
Revises: 0034

When the coaches run out of water (or the bins fill up) before the next station Train Master chose, the crew adds
another halt of the journey's route as an emergency station and records the work there. The station is created
together with its first record (sync op station_activity.create carrying `emergency_station`), so the journey's
list is frozen from then on and Train Master never deactivates it.

journey_station_tasks.is_emergency: false for every existing task.
"""
import sqlalchemy as sa
from alembic import op

revision = "0035"
down_revision = "0034"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("journey_station_tasks", sa.Column("is_emergency", sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade() -> None:
    with op.batch_alter_table("journey_station_tasks") as t:
        t.drop_column("is_emergency")
