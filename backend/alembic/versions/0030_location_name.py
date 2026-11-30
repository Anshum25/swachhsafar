"""The place name of a captured location.

Revision ID: 0030
Revises: 0029

attendance, inspections, passenger_feedback, railway_feedback and complaints get location_name: the address
the device showed for its GPS fix (reverse geocoded when the record was taken), so reports can say where a
photo or feedback was taken in words. Nullable: records taken offline, and every record before this, have none.
"""
import sqlalchemy as sa
from alembic import op

revision = "0030"
down_revision = "0029"
branch_labels = None
depends_on = None

TABLES = ["attendance", "inspections", "passenger_feedback", "railway_feedback", "complaints"]


def upgrade() -> None:
    for table in TABLES:
        op.add_column(table, sa.Column("location_name", sa.String(300), nullable=True))


def downgrade() -> None:
    for table in TABLES:
        op.drop_column(table, "location_name")
