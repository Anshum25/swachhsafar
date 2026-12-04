"""Ticket number for passenger feedback in General coaches.

Revision ID: 0048
Revises: 0047

A General (unreserved) coach has no PNR: the passenger's ticket number (UTS / journey ticket) is asked with
the seat number instead (passenger_feedback.ticket_no). It is kept as typed and not checked.
"""
import sqlalchemy as sa
from alembic import op

revision = "0048"
down_revision = "0047"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("passenger_feedback") as batch:
        batch.add_column(sa.Column("ticket_no", sa.String(length=20), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("passenger_feedback") as batch:
        batch.drop_column("ticket_no")
