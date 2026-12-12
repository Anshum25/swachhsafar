"""The office's four paper feedback forms (AC, Non-AC, Vande Bharat, SMC) and its SMC stations.

Revision ID: 0073
Revises: 0072

Masters > Feedback forms: each office words the header and footer of its four forms, and picks the stations whose
feedback prints on the SMC form. The table is not stored: its rows are the question bank's rating questions and
its columns the bank's faces. NULL: the railway's own wording everywhere and no SMC station.
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

JSONType = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")

revision = "0073"
down_revision = "0072"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("clients", sa.Column("feedback_forms", JSONType, nullable=True))


def downgrade() -> None:
    op.drop_column("clients", "feedback_forms")
