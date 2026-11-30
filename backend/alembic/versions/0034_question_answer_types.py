"""Question answer types, as on a Google Form: each question is answered by an emoji rating, one choice (radio),
several choices (checkboxes) or text.

Revision ID: 0034
Revises: 0033

questions.answer_type: rating | choice | checkbox | text (existing questions are ratings).
questions.options: the choices of a choice/checkbox question, in order; NULL for rating and text.

Answers keep using the *_feedback_ratings tables: value is the rating (or the 1-based choice picked), choices the
1-based choices ticked on a checkbox question, answer_text a text answer. value becomes nullable for the last two.
Only rating questions count towards PSI.
"""
import sqlalchemy as sa
from alembic import op

revision = "0034"
down_revision = "0033"
branch_labels = None
depends_on = None

ANSWER_TABLES = ("passenger_feedback_ratings", "railway_feedback_ratings")


def upgrade() -> None:
    with op.batch_alter_table("questions") as batch:
        batch.add_column(sa.Column("answer_type", sa.String(10), nullable=False, server_default="rating"))
        batch.add_column(sa.Column("options", sa.JSON(), nullable=True))
    for table in ANSWER_TABLES:
        with op.batch_alter_table(table) as batch:
            batch.alter_column("value", existing_type=sa.Integer(), nullable=True)
            batch.add_column(sa.Column("choices", sa.JSON(), nullable=True))
            batch.add_column(sa.Column("answer_text", sa.Text(), nullable=True))


def downgrade() -> None:
    for table in ANSWER_TABLES:
        op.execute(f"DELETE FROM {table} WHERE value IS NULL")
        with op.batch_alter_table(table) as batch:
            batch.drop_column("answer_text")
            batch.drop_column("choices")
            batch.alter_column("value", existing_type=sa.Integer(), nullable=False)
    with op.batch_alter_table("questions") as batch:
        batch.drop_column("options")
        batch.drop_column("answer_type")
