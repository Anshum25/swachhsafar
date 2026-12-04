"""PNR re-check of feedback saved while PNR fetching was switched off.

Revision ID: 0050
Revises: 0049

With the master switch "PNR fetching" off, passenger feedback is saved without asking the PNR service. Each
such record that has a PNR is flagged passenger_feedback.repnr_check = 0 (waiting for the re-check); the
scheduled job `python -m app.cli recheck-pnrs` checks them once PNR fetching is on again and sets 1. NULL:
the record never needed a re-check (checked live, no PNR, or a General coach).
"""
import sqlalchemy as sa
from alembic import op

revision = "0050"
down_revision = "0049"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("passenger_feedback") as batch:
        batch.add_column(sa.Column("repnr_check", sa.SmallInteger(), nullable=True))
        batch.create_check_constraint(op.f("ck_passenger_feedback_repnr_check_values"), "repnr_check IN (0, 1)")
    op.create_index("ix_passenger_feedback_repnr_pending", "passenger_feedback", ["repnr_check"],
                    postgresql_where=sa.text("repnr_check = 0"), sqlite_where=sa.text("repnr_check = 0"))


def downgrade() -> None:
    op.drop_index("ix_passenger_feedback_repnr_pending", table_name="passenger_feedback")
    with op.batch_alter_table("passenger_feedback") as batch:
        batch.drop_constraint(op.f("ck_passenger_feedback_repnr_check_values"), type_="check")
        batch.drop_column("repnr_check")
