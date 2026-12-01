"""Rating face scores: what each answer face of a question bank is worth in reports.

Revision ID: 0036
Revises: 0035

question_banks.option_scores: one number from 0 to 1 per option_labels entry, worst first (e.g. Poor 0.2 ...
Excellent 1). Reports count a rating as scale_min + score * (scale_max - scale_min), so averages and PSI follow
the scores. NULL (every existing bank) keeps the evenly spaced faces, so no report changes.
"""
import sqlalchemy as sa
from alembic import op

revision = "0036"
down_revision = "0035"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("question_banks", sa.Column("option_scores", sa.JSON(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("question_banks") as t:
        t.drop_column("option_scores")
