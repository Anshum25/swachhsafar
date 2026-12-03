"""Role rights by division kind become per-division rights.

Revision ID: 0041
Revises: 0040

Offices are made of stations only now: the Role rights page offers the whole office and one division, no longer
"every station (or headquarters) of the office". A rule saved at that scope (role_permissions.division_kind)
would keep applying with nothing on the page to show or clear it, so each one is turned into the same rule on
every division of that kind in that office -- where the division has no rule of its own, which already won over
it -- and then removed. What every role may do in every division stays exactly as it was. Not reversed: the
per-division rows are indistinguishable from ones set by hand.
"""
import uuid

import sqlalchemy as sa
from alembic import op

revision = "0041"
down_revision = "0040"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    rp = sa.table("role_permissions", sa.column("id", sa.Uuid), sa.column("role_id", sa.Integer),
                  sa.column("permission_code", sa.String), sa.column("client_id", sa.Uuid),
                  sa.column("division_kind", sa.String), sa.column("division_id", sa.Uuid), sa.column("effect", sa.String))
    divisions = sa.table("divisions", sa.column("id", sa.Uuid), sa.column("client_id", sa.Uuid),
                         sa.column("kind", sa.String))
    kind_rows = bind.execute(sa.select(rp.c.role_id, rp.c.permission_code, rp.c.client_id, rp.c.division_kind,
                                       rp.c.effect).where(rp.c.division_kind.is_not(None))).all()
    if not kind_rows:
        return
    new = []
    for role_id, code, client_id, kind, effect in kind_rows:
        targets = bind.execute(sa.select(divisions.c.id).where(divisions.c.client_id == client_id,
                                                                divisions.c.kind == kind)).scalars().all()
        for division_id in targets:
            own = bind.execute(sa.select(sa.func.count()).select_from(rp).where(
                rp.c.role_id == role_id, rp.c.permission_code == code, rp.c.division_id == division_id)).scalar()
            if not own:
                new.append(dict(id=uuid.uuid4(), role_id=role_id, permission_code=code, division_id=division_id,
                                effect=effect))
    if new:
        op.bulk_insert(rp, new)
    bind.execute(sa.delete(rp).where(rp.c.division_kind.is_not(None)))


def downgrade() -> None:
    pass
