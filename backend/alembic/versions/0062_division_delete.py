"""Stations can be deleted: divisions.deleted_at.

Revision ID: 0062
Revises: 0061

A deleted station leaves every list, picker and scope (the Super Admin's included). Its journeys, attendance and
other records keep its division_id, so the row stays. Its code and railway station are freed (services/org.
delete_division renames the code and clears station_code) so the same station can be set up again.
"""
import sqlalchemy as sa
from alembic import op

revision = "0062"
down_revision = "0061"
branch_labels = None
depends_on = None


# Plain ALTER TABLE, never a batch rebuild: on SQLite (the single-PC deployment) rebuilding divisions would drop the
# table under every row that references it, which foreign keys refuse (or cascade).
def upgrade() -> None:
    op.add_column("divisions", sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column("divisions", "deleted_at")
