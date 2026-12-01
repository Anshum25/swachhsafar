"""Station activity records keep the place name of their location, as attendance and inspections do.

Revision ID: 0037
Revises: 0036

station_activity_records.location_name: looked up on the device when it is online (GET /geo/reverse), shown on
the record and stamped on its photos. NULL offline, without a fix, and for every existing record.
"""
import sqlalchemy as sa
from alembic import op

revision = "0037"
down_revision = "0036"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("station_activity_records", sa.Column("location_name", sa.String(300), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("station_activity_records") as t:
        t.drop_column("location_name")
