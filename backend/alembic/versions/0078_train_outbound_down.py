"""What the two trains of a round trip are called: trains.outbound_down.

Revision ID: 0078
Revises: 0077

Train Master chooses whether the originating (going) train is called Down, its return train then Up, or the other
way round. Only the words on inspections and feedback change: records keep the going train as direction 1 and its
rounds first. On by default, so every train, the ones already there included, calls its originating train Down.
"""
import sqlalchemy as sa
from alembic import op

revision = "0078"
down_revision = "0077"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("trains") as batch:
        batch.add_column(sa.Column("outbound_down", sa.Boolean(), nullable=False, server_default=sa.true()))


def downgrade() -> None:
    with op.batch_alter_table("trains") as batch:
        batch.drop_column("outbound_down")
