"""Up to 100 inspections per round (trains.inspection_rounds_per_day), from 25.

Revision ID: 0058
Revises: 0057

Downgrade brings trains above 25 back to 25; their journeys keep the number they were made with.
"""
from alembic import op

revision = "0058"
down_revision = "0057"
branch_labels = None
depends_on = None


def _limit(n: int) -> None:
    with op.batch_alter_table("trains") as batch:
        batch.drop_constraint(op.f("ck_trains_rounds_range"), type_="check")
        batch.create_check_constraint(
            op.f("ck_trains_rounds_range"), f"inspection_rounds_per_day >= 1 AND inspection_rounds_per_day <= {n}")


def upgrade() -> None:
    _limit(100)


def downgrade() -> None:
    op.execute("UPDATE trains SET inspection_rounds_per_day = 25 WHERE inspection_rounds_per_day > 25")
    _limit(25)
