"""Inspection rounds as columns: trains.inspection_columns and the journey's copy of it.

Revision ID: 0045
Revises: 0044

Train Master asks for rounds (going + return, so the number of columns is twice the rounds) and the number
of inspections in each round (rows, before/after cells). inspection_columns holds the columns and
inspection_rounds_per_day the rows; an inspection record's `day` is then its column (round). Empty keeps the
old layout (a column per operational day when day-wise, otherwise one) until the train is saved again.
"""
import sqlalchemy as sa
from alembic import op

revision = "0045"
down_revision = "0044"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("trains") as batch:
        batch.add_column(sa.Column("inspection_columns", sa.Integer(), nullable=True))
        batch.create_check_constraint(
            op.f("ck_trains_inspection_columns_range"), "inspection_columns IS NULL OR (inspection_columns >= 1 AND inspection_columns <= 20)")
    with op.batch_alter_table("journeys") as batch:
        batch.add_column(sa.Column("inspection_columns", sa.Integer(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("journeys") as batch:
        batch.drop_column("inspection_columns")
    with op.batch_alter_table("trains") as batch:
        batch.drop_constraint(op.f("ck_trains_inspection_columns_range"), type_="check")
        batch.drop_column("inspection_columns")
