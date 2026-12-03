"""Master-data rights move to the module they configure.

Revision ID: 0041
Revises: 0040

questions.manage, inventory.items.manage and complaints.masters.manage were filed under the always-on
"masters" module, so an office without Feedback, Inventory or Complaints still saw and could edit their
master lists. They now belong to feedback, inventory and complaints (app/security/catalog.py), which strips
them with the module.
"""
from alembic import op

revision = "0041"
down_revision = "0040"
branch_labels = None
depends_on = None

MOVES = {"questions.manage": "feedback", "inventory.items.manage": "inventory", "complaints.masters.manage": "complaints"}


def upgrade() -> None:
    for code, module in MOVES.items():
        op.execute(f"UPDATE permissions SET module = '{module}' WHERE code = '{code}'")


def downgrade() -> None:
    for code in MOVES:
        op.execute(f"UPDATE permissions SET module = 'masters' WHERE code = '{code}'")
