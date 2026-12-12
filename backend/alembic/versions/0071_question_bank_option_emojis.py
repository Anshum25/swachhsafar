"""A question bank can show an emoji for each rating face instead of the drawn face: question_banks.option_emojis.

Revision ID: 0071
Revises: 0070

A JSON list, one entry per option_labels entry (worst first), "" where the drawn face stays. NULL = drawn faces only,
as before. Display only: answers, scores and PSI are unchanged.
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

JSONType = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")

revision = "0071"
down_revision = "0070"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("question_banks", sa.Column("option_emojis", JSONType, nullable=True))


def downgrade() -> None:
    op.drop_column("question_banks", "option_emojis")
