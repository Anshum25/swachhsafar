"""An employee's photo: users.photo_media_id.

Revision ID: 0079
Revises: 0078

An administrator adds a photo to an employee's profile (Users > profile). It is shown there and beside the
employee's name in the attendance summary. The file is a media object of the new kind profile_photo
(media_objects.kind is VARCHAR(24) without a CHECK, so no schema change for it).

The foreign key to media_objects is added on PostgreSQL only: SQLite cannot add a constraint to an existing table
without rebuilding it, and users cannot be rebuilt there while the user_auth_profiles view (0008) reads it. The
server only stores a photo it has checked (services/org.set_user_photo), so the reference holds either way.

Downgrade drops the column; the photos' files stay in storage and their media rows are removed, since the older
code has no rule for the kind.
"""
import sqlalchemy as sa
from alembic import op

revision = "0079"
down_revision = "0078"
branch_labels = None
depends_on = None

FK = "fk_users_photo_media_id_media_objects"


def _sqlite() -> bool:
    return op.get_bind().dialect.name == "sqlite"


def upgrade() -> None:
    op.add_column("users", sa.Column("photo_media_id", sa.Uuid(), nullable=True))
    if not _sqlite():
        op.create_foreign_key(op.f(FK), "users", "media_objects", ["photo_media_id"], ["id"])


def downgrade() -> None:
    if not _sqlite():
        op.drop_constraint(op.f(FK), "users", type_="foreignkey")
    op.drop_column("users", "photo_media_id")
    op.get_bind().execute(sa.text("DELETE FROM media_objects WHERE kind = 'profile_photo'"))
