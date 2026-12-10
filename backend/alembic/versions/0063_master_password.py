"""Master password: a Super Admin's second password that signs in as any other employee.

Revision ID: 0063
Revises: 0062

One row per Super Admin who set one, hashed like every password (app/security/passwords.py). Typed with another
employee's username at the ordinary sign-in it opens that employee's account (never a Super Admin's); every such
sign-in is audited and recorded as a security event (services/auth.login_password).
"""
import sqlalchemy as sa
from alembic import op

revision = "0063"
down_revision = "0062"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "master_passwords",
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("password_hash", sa.String(512), nullable=False),
        sa.Column("set_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_master_passwords_updated_at", "master_passwords", ["updated_at"])


def downgrade() -> None:
    op.drop_index("ix_master_passwords_updated_at", table_name="master_passwords")
    op.drop_table("master_passwords")
