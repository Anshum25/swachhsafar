"""Railway official feedback per train: trains.railway_feedback_target.

Revision ID: 0057
Revises: 0056

Train Master says how many railway official feedbacks a journey needs in each direction: that many on the up
train and as many again on the down train. Empty (every existing train) keeps what was there before: one in
each direction, within the division's railway_feedback_limit_per_journey.
"""
import sqlalchemy as sa
from alembic import op

revision = "0057"
down_revision = "0056"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("trains") as batch:
        batch.add_column(sa.Column("railway_feedback_target", sa.Integer(), nullable=True))
        batch.create_check_constraint(
            op.f("ck_trains_railway_feedback_target_range"),
            "railway_feedback_target IS NULL OR (railway_feedback_target >= 1 AND railway_feedback_target <= 100)")


def downgrade() -> None:
    with op.batch_alter_table("trains") as batch:
        batch.drop_constraint(op.f("ck_trains_railway_feedback_target_range"), type_="check")
        batch.drop_column("railway_feedback_target")
