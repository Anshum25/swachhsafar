"""App-wide master settings and "Agree without OTP".

Revision ID: 0047
Revises: 0046

app_settings holds the switches Super Admin sets for the whole app (row "master": PNR fetching on/off, SMS
on/off); they override every division's policy. passenger_feedback.temp_otp keeps the code a collector typed
when the passenger agreed to give feedback without the SMS code (division policy passenger_otp_agree_allowed):
it is never checked, only kept so the record shows how the feedback was let through.
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0047"
down_revision = "0046"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "app_settings",
        sa.Column("key", sa.String(length=32), nullable=False),
        sa.Column("settings", sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql"), nullable=False),
        sa.Column("updated_by_id", sa.Uuid(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(["updated_by_id"], ["users.id"], name=op.f("fk_app_settings_updated_by_id_users")),
        sa.PrimaryKeyConstraint("key", name=op.f("pk_app_settings")),
    )
    op.create_index(op.f("ix_app_settings_updated_at"), "app_settings", ["updated_at"])
    with op.batch_alter_table("passenger_feedback") as batch:
        batch.add_column(sa.Column("temp_otp", sa.String(length=8), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("passenger_feedback") as batch:
        batch.drop_column("temp_otp")
    op.drop_index(op.f("ix_app_settings_updated_at"), table_name="app_settings")
    op.drop_table("app_settings")
