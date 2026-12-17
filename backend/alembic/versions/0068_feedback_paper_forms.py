"""The railway's paper feedback forms: feedback_forms, and question_banks.form_ac_id / form_non_ac_id.

Revision ID: 0068
Revises: 0067

Reports > Feedback forms prints each feedback on the official page (ANNEXURE-S4 AC, TS-13 Non-AC, TS-12 Vande
Bharat...): the page is kept as the PDF the railway issued and the answers are stamped onto it where the form's
layout says. Super Admin adds and edits forms in Masters > Feedback forms and gives each question bank one for AC
coaches and one for the others, so a train with its own bank (Vande Bharat) prints on its own form and a station
on its station's. SQLite gets the two bank columns without foreign keys (no table rebuild).
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0068"
down_revision = "0067"
branch_labels = None
depends_on = None

FORMS = (("form_ac_id", "fk_question_banks_form_ac_id"), ("form_non_ac_id", "fk_question_banks_form_non_ac_id"))


def _sqlite() -> bool:
    return op.get_bind().dialect.name == "sqlite"


def upgrade() -> None:
    op.create_table(
        "feedback_forms",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("code", sa.String(40), nullable=False, unique=True),
        sa.Column("name", sa.String(150), nullable=False),
        sa.Column("page_pdf", sa.LargeBinary(), nullable=False),
        sa.Column("width", sa.Numeric(8, 2), nullable=False),
        sa.Column("height", sa.Numeric(8, 2), nullable=False),
        sa.Column("layout", sa.JSON().with_variant(postgresql.JSONB(), "postgresql"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_feedback_forms_updated_at", "feedback_forms", ["updated_at"])
    for column, fk in FORMS:
        if _sqlite():
            op.add_column("question_banks", sa.Column(column, sa.Uuid(), nullable=True))
        else:
            op.add_column("question_banks", sa.Column(column, sa.Uuid(), sa.ForeignKey("feedback_forms.id", name=fk),
                                                      nullable=True))


def downgrade() -> None:
    for column, fk in FORMS:
        if not _sqlite():
            op.drop_constraint(fk, "question_banks", type_="foreignkey")
        op.drop_column("question_banks", column)
    op.drop_index("ix_feedback_forms_updated_at", table_name="feedback_forms")
    op.drop_table("feedback_forms")
