"""Trains can be deleted: trains.deleted_at.

Revision ID: 0061
Revises: 0060

A deleted train leaves the Train Master and every picker, but its journeys, reports and records keep pointing at it,
so the row stays (deleted_at set, is_active false). Its number is free again: the unique rule (division_id, train_no)
becomes a unique index over the trains not deleted, so the same train can be added anew later.

Downgrade refuses while a deleted train shares its number with another train of its division.
"""
import sqlalchemy as sa
from alembic import op

revision = "0061"
down_revision = "0060"
branch_labels = None
depends_on = None

OLD = "uq_trains_division_id_train_no"
NEW = "uq_trains_live_division_id_train_no"
LIVE = sa.text("deleted_at IS NULL")


def upgrade() -> None:
    with op.batch_alter_table("trains") as batch:
        batch.add_column(sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True))
        batch.drop_constraint(OLD, type_="unique")
    op.create_index(NEW, "trains", ["division_id", "train_no"], unique=True, postgresql_where=LIVE, sqlite_where=LIVE)


def downgrade() -> None:
    clash = op.get_bind().scalar(sa.text(
        "SELECT count(*) FROM (SELECT division_id, train_no FROM trains GROUP BY division_id, train_no HAVING count(*) > 1) x"))
    if clash:
        raise RuntimeError(f"{clash} train number(s) were added again after being deleted: the old unique rule cannot hold them")
    op.drop_index(NEW, table_name="trains")
    with op.batch_alter_table("trains") as batch:
        batch.create_unique_constraint(OLD, ["division_id", "train_no"])
        batch.drop_column("deleted_at")
