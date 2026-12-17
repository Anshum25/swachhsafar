"""The standard OBHS passenger feedback questions, as a default (all-division) question bank.

Seven questions, each asked in AC coaches, Non-AC coaches or both. General coaches get the Non-AC ones (as
0018 did for every question). The answers are the usual five faces, Poor ... Excellent. No Hindi text yet:
add it in Masters > Question banks.

The bank is made active only if no default passenger bank is active already, so a bank an office set up
stays in use; otherwise Super Admin activates it, or assigns it to stations, from Masters > Question banks.
"""
import uuid

import sqlalchemy as sa
from alembic import op

revision = "0048"
down_revision = "0047"
branch_labels = None
depends_on = None

BANK_ID = uuid.UUID("5e0b6c1a-0b45-4d8e-9a51-0b45c0de0048")
BANK_NAME = "OBHS passenger feedback"
OPTIONS = ["Poor", "Average", "Good", "Very Good", "Excellent"]

# (text, AC coaches, Non-AC coaches)
QUESTIONS = [
    ("Cleaning of toilets (including toilet floor, commode pan, wall panels, shelf, mirror, wash basin, "
     "Disinfection and provision of Deodorant etc.)", True, False),
    ("Cleaning of Passenger Compartment (including cleaning of passenger aisle, vestibule area, doorway area and "
     "doorway wash basin, spraying of air freshener and cleaning of dust bin)", True, False),
    ("Collection of garbage from the coach compartments and Clearance of dustbins.", True, False),
    ("Spraying of Mosquito/Cockroach/Fly Repellent and Providing Glue Board whenever required or on demand by "
     "passengers.", True, False),
    ("Cleaning of toilets, wash basin and other fittings (including disinfection and provision of Deodorant etc.)",
     False, True),
    ("Complete Cleaning of Passenger Compartment (including spraying of air freshener and cleaning of dust bin)",
     False, True),
    ("Behavior/Response of Janitors/Supervisor (Including hygiene & cleanliness of Janitor / Supervisor).", True, True),
]

banks = sa.table(
    "question_banks",
    sa.column("id", sa.Uuid()), sa.column("division_id", sa.Uuid()), sa.column("audience", sa.String()),
    sa.column("name", sa.String()), sa.column("scale_min", sa.Integer()), sa.column("scale_max", sa.Integer()),
    sa.column("option_labels", sa.JSON()), sa.column("is_active", sa.Boolean()),
)
questions = sa.table(
    "questions",
    sa.column("id", sa.Uuid()), sa.column("bank_id", sa.Uuid()), sa.column("position", sa.Integer()),
    sa.column("text_en", sa.Text()), sa.column("text_hi", sa.Text()), sa.column("applies_ac", sa.Boolean()),
    sa.column("applies_non_ac", sa.Boolean()), sa.column("applies_gen", sa.Boolean()),
    sa.column("required", sa.Boolean()), sa.column("psi_weight", sa.Numeric()), sa.column("answer_type", sa.String()),
)


def upgrade() -> None:
    conn = op.get_bind()
    active_default = conn.execute(sa.select(sa.func.count()).select_from(banks).where(
        banks.c.division_id.is_(None), banks.c.audience == "passenger", banks.c.is_active.is_(True))).scalar()
    conn.execute(banks.insert().values(
        id=BANK_ID, division_id=None, audience="passenger", name=BANK_NAME, scale_min=1, scale_max=len(OPTIONS),
        option_labels=OPTIONS, is_active=not active_default))
    conn.execute(questions.insert(), [
        dict(id=uuid.uuid4(), bank_id=BANK_ID, position=pos, text_en=text, text_hi=None, applies_ac=ac,
             applies_non_ac=non_ac, applies_gen=non_ac, required=True, psi_weight=None, answer_type="rating")
        for pos, (text, ac, non_ac) in enumerate(QUESTIONS, 1)])


def downgrade() -> None:
    # Only while no feedback was answered on it; after that the bank is part of the record and stays.
    conn = op.get_bind()
    used = sum(conn.execute(sa.select(sa.func.count()).select_from(sa.table(t, sa.column("bank_id", sa.Uuid())))
                            .where(sa.column("bank_id", sa.Uuid()) == BANK_ID)).scalar()
               for t in ("passenger_feedback", "railway_feedback"))
    if not used:
        conn.execute(questions.delete().where(questions.c.bank_id == BANK_ID))
        conn.execute(banks.delete().where(banks.c.id == BANK_ID))
