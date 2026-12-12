"""A rating question can ask for remarks when it is answered Not attended: questions.remarks_on_not_attended.

Revision ID: 0069
Revises: 0068

Set per question in the question bank. When the passenger (or railway official) picks the bank's "Not attended"
answer on such a question, a remarks box opens under it; filling it is optional. The remark is stored with the
answer itself (passenger_feedback_ratings / railway_feedback_ratings.answer_text, unused for ratings until now),
so no answer table changes, and it is shown in the reports and written on the railway's printed form.
"""
import sqlalchemy as sa
from alembic import op

revision = "0069"
down_revision = "0068"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("questions", sa.Column("remarks_on_not_attended", sa.Boolean(), nullable=False,
                                         server_default=sa.false()))


def downgrade() -> None:
    op.drop_column("questions", "remarks_on_not_attended")
