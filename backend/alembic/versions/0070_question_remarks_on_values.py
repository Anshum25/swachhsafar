"""A rating question can ask for remarks on any answers picked in the question bank: questions.remarks_on_values.

Revision ID: 0070
Revises: 0069

A JSON list of the bank's scale values (e.g. [1] = Poor, [1, 2] = Poor and Average) that open the remarks box under
the question when answered. It widens 0069's remarks_on_not_attended, which still holds for older banks. The remark
is kept on the answer as before (ratings answer_text), so no answer table changes.
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

JSONType = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")

revision = "0070"
down_revision = "0069"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("questions", sa.Column("remarks_on_values", JSONType, nullable=True))


def downgrade() -> None:
    op.drop_column("questions", "remarks_on_values")
