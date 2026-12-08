"""Usernames: every employee can sign in with a username and password.

Revision ID: 0052
Revises: 0051

users.username (lower case, unique among employees not deleted). Existing employees get:
- Super Admin: "superadmin" (a second one "superadmin2", and so on, since a username belongs to one person);
- everyone else: their mobile number. Those without a mobile get none until one is entered.
A value that is another employee's ID is not used, because the ID signs in too. Email and Employee ID keep working.
"""
import sqlalchemy as sa
from alembic import op

revision = "0052"
down_revision = "0051"
branch_labels = None
depends_on = None

SUPER_ADMIN = 1
LIVE = sa.text("status <> 'deleted' AND username IS NOT NULL")


def upgrade() -> None:
    op.add_column("users", sa.Column("username", sa.String(length=50), nullable=True))
    bind = op.get_bind()
    users = sa.table("users", sa.column("id", sa.Uuid), sa.column("emp_id", sa.String), sa.column("mobile", sa.String),
                     sa.column("role_id", sa.Integer), sa.column("status", sa.String), sa.column("created_at", sa.DateTime),
                     sa.column("username", sa.String))
    rows = bind.execute(sa.select(users.c.id, users.c.emp_id, users.c.mobile, users.c.role_id, users.c.status)
                        .where(users.c.status != "deleted").order_by(users.c.created_at, users.c.id)).all()
    owner = {r.emp_id.lower(): r.id for r in rows}
    used: set[str] = set()
    new: list[dict] = []

    def give(row, username: str) -> bool:
        if username in used or owner.get(username, row.id) != row.id:
            return False
        used.add(username)
        new.append(dict(uid=row.id, name=username))
        return True

    for row in sorted((r for r in rows if r.role_id == SUPER_ADMIN), key=lambda r: r.status != "active"):
        n = 1
        while not give(row, "superadmin" if n == 1 else f"superadmin{n}"):
            n += 1
    for row in rows:
        if row.role_id != SUPER_ADMIN and row.mobile:
            give(row, row.mobile)
    if new:
        bind.execute(users.update().where(users.c.id == sa.bindparam("uid")).values(username=sa.bindparam("name")), new)
    op.create_index("uq_users_username_live", "users", [sa.literal_column("lower(username)")], unique=True,
                    postgresql_where=LIVE, sqlite_where=LIVE)


def downgrade() -> None:
    op.drop_index("uq_users_username_live", table_name="users")
    op.drop_column("users", "username")
