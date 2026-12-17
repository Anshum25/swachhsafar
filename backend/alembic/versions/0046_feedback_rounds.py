"""Passenger feedback in rounds.

Revision ID: 0046
Revises: 0045

Train Master asks for two things only: how many feedbacks each coach needs in a round
(trains.feedback_round_target) and how many rounds a journey has (trains.feedback_rounds). Each passenger
feedback records the round it was taken in (passenger_feedback.round_no). Feedback taken before rounds existed
is put in the round of its journey day, which is how the coach cards showed it.
"""
import sqlalchemy as sa
from alembic import op

revision = "0046"
down_revision = "0045"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("trains") as batch:
        batch.add_column(sa.Column("feedback_round_target", sa.Integer(), nullable=True))
        batch.add_column(sa.Column("feedback_rounds", sa.Integer(), nullable=True))
        batch.create_check_constraint(
            op.f("ck_trains_feedback_round_target_range"),
            "feedback_round_target IS NULL OR (feedback_round_target >= 1 AND feedback_round_target <= 100)")
        batch.create_check_constraint(
            op.f("ck_trains_feedback_rounds_range"), "feedback_rounds IS NULL OR (feedback_rounds >= 1 AND feedback_rounds <= 30)")
    with op.batch_alter_table("passenger_feedback") as batch:
        batch.add_column(sa.Column("round_no", sa.Integer(), nullable=True))
    op.execute("UPDATE passenger_feedback SET round_no = journey_day WHERE round_no IS NULL")


def downgrade() -> None:
    with op.batch_alter_table("passenger_feedback") as batch:
        batch.drop_column("round_no")
    with op.batch_alter_table("trains") as batch:
        batch.drop_constraint(op.f("ck_trains_feedback_rounds_range"), type_="check")
        batch.drop_constraint(op.f("ck_trains_feedback_round_target_range"), type_="check")
        batch.drop_column("feedback_rounds")
        batch.drop_column("feedback_round_target")
