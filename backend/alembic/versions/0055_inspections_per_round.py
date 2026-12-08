"""Up to 25 inspections per round (trains.inspection_rounds_per_day), from 20.

Revision ID: 0055
Revises: 0054

Downgrade brings trains above 20 back to 20; their journeys keep the number they were made with.
"""
from alembic import op

revision = "0055"
down_revision = "0054"
branch_labels = None
depends_on = None


def _limit(n: int) -> None:
    with op.batch_alter_table("trains") as batch:
        batch.drop_constraint(op.f("ck_trains_rounds_range"), type_="check")
        batch.create_check_constraint(
            op.f("ck_trains_rounds_range"), f"inspection_rounds_per_day >= 1 AND inspection_rounds_per_day <= {n}")


def upgrade() -> None:
    _limit(25)


def downgrade() -> None:
    op.execute("UPDATE trains SET inspection_rounds_per_day = 20 WHERE inspection_rounds_per_day > 20")
    _limit(20)
