"""Question banks for railway officials: a copy of every passenger bank in use.

Revision ID: 0056
Revises: 0055

Each active passenger bank (the default one, and each station's own) gets a railway bank with the same questions,
coaches, answers and scores, active in the same place. From then on it is edited on its own in Masters > Question
banks. A station where a railway bank is already in use (its own, or the default one) keeps it.

Downgrade removes the copies nobody answered; one with feedback is part of the record and stays, switched off.
"""
import re
import uuid

import sqlalchemy as sa
from alembic import op

revision = "0056"
down_revision = "0055"
branch_labels = None
depends_on = None

COPIES = uuid.UUID("5e0b6c1a-0b45-4d8e-9a51-0b45c0de0056")  # a copy's id comes from its source's, so downgrade finds it
JSON = sa.JSON(none_as_null=True)

banks = sa.table(
    "question_banks",
    sa.column("id", sa.Uuid()), sa.column("division_id", sa.Uuid()), sa.column("audience", sa.String()),
    sa.column("name", sa.String()), sa.column("scale_min", sa.Integer()), sa.column("scale_max", sa.Integer()),
    sa.column("option_labels", JSON), sa.column("option_scores", JSON), sa.column("is_active", sa.Boolean()),
)
questions = sa.table(
    "questions",
    sa.column("id", sa.Uuid()), sa.column("bank_id", sa.Uuid()), sa.column("position", sa.Integer()),
    sa.column("text_en", sa.Text()), sa.column("text_hi", sa.Text()), sa.column("applies_ac", sa.Boolean()),
    sa.column("applies_non_ac", sa.Boolean()), sa.column("applies_gen", sa.Boolean()),
    sa.column("required", sa.Boolean()), sa.column("psi_weight", sa.Numeric()), sa.column("answer_type", sa.String()),
    sa.column("options", JSON),
)


def railway_name(name: str) -> str:
    """OBHS passenger feedback -> OBHS railway official feedback."""
    new, n = re.subn("passenger", "railway official", name, count=1, flags=re.IGNORECASE)
    return (new if n else f"{name[:81]} (railway official)")[:100]


def upgrade() -> None:
    conn = op.get_bind()
    active = conn.execute(sa.select(banks).where(banks.c.is_active.is_(True))).mappings().all()
    railway = {b["division_id"] for b in active if b["audience"] == "railway"}
    for b in active:
        if b["audience"] != "passenger" or b["division_id"] in railway or None in railway:
            continue
        copy = uuid.uuid5(COPIES, str(b["id"]))
        conn.execute(banks.insert().values(**{**b, "id": copy, "audience": "railway", "name": railway_name(b["name"])}))
        rows = conn.execute(sa.select(questions).where(questions.c.bank_id == b["id"])).mappings().all()
        if rows:
            conn.execute(questions.insert(), [{**q, "id": uuid.uuid4(), "bank_id": copy} for q in rows])


def downgrade() -> None:
    conn = op.get_bind()
    feedback = sa.table("railway_feedback", sa.column("bank_id", sa.Uuid()))
    used = set(conn.execute(sa.select(feedback.c.bank_id).distinct()).scalars())
    ids = set(conn.execute(sa.select(banks.c.id)).scalars())
    for copy in {uuid.uuid5(COPIES, str(i)) for i in ids} & ids:
        if copy in used:
            conn.execute(banks.update().where(banks.c.id == copy).values(is_active=False))
        else:
            conn.execute(questions.delete().where(questions.c.bank_id == copy))
            conn.execute(banks.delete().where(banks.c.id == copy))
