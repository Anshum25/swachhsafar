"""A train's own question bank: question_banks.train_id.

Revision ID: 0066
Revises: 0065

A train can have its own passenger and railway question bank (a Vande Bharat, say), set in Train Master. Such a
bank belongs to the train only: it is never a station's bank or the default one, the Question Banks page and the
station assignment do not touch it, and feedback on the train's journeys is asked its questions before the
station's (services/feedback.journey_bank). Its division_id is the train's division (rights, sync).

The two "one active bank" rules (per station, and the default) now hold for station and default banks only; a
third holds one active bank per train and audience. Index changes need no table rebuild, so SQLite gets them too.
"""
import sqlalchemy as sa
from alembic import op

revision = "0066"
down_revision = "0065"
branch_labels = None
depends_on = None

DIVISION = "uq_question_banks_active_division"
DEFAULT = "uq_question_banks_active_default"
TRAIN = "uq_question_banks_active_train"


def _sqlite() -> bool:
    return op.get_bind().dialect.name == "sqlite"


def _station_indexes(extra: str) -> None:
    division = sa.text(f"is_active AND division_id IS NOT NULL{extra}")
    default = sa.text(f"is_active AND division_id IS NULL{extra}")
    op.create_index(DIVISION, "question_banks", ["division_id", "audience"], unique=True,
                    postgresql_where=division, sqlite_where=division)
    op.create_index(DEFAULT, "question_banks", ["audience"], unique=True, postgresql_where=default, sqlite_where=default)


def upgrade() -> None:
    if _sqlite():  # SQLite cannot add a foreign key to an existing table without rebuilding it
        op.add_column("question_banks", sa.Column("train_id", sa.Uuid(), nullable=True))
    else:
        op.add_column("question_banks", sa.Column("train_id", sa.Uuid(), sa.ForeignKey(
            "trains.id", name="fk_question_banks_train_id_trains"), nullable=True))
    op.create_index("ix_question_banks_train_id", "question_banks", ["train_id"])
    op.drop_index(DIVISION, table_name="question_banks")
    op.drop_index(DEFAULT, table_name="question_banks")
    _station_indexes(" AND train_id IS NULL")
    train = sa.text("is_active AND train_id IS NOT NULL")
    op.create_index(TRAIN, "question_banks", ["train_id", "audience"], unique=True,
                    postgresql_where=train, sqlite_where=train)


def downgrade() -> None:
    bind = op.get_bind()
    if bind.scalar(sa.text("SELECT count(*) FROM question_banks WHERE train_id IS NOT NULL")):
        raise RuntimeError("Trains have their own question banks: remove them in Train Master before downgrading")
    op.drop_index(TRAIN, table_name="question_banks")
    op.drop_index(DIVISION, table_name="question_banks")
    op.drop_index(DEFAULT, table_name="question_banks")
    _station_indexes("")
    op.drop_index("ix_question_banks_train_id", table_name="question_banks")
    if _sqlite():
        op.drop_column("question_banks", "train_id")
        return
    op.drop_constraint("fk_question_banks_train_id_trains", "question_banks", type_="foreignkey")
    op.drop_column("question_banks", "train_id")
