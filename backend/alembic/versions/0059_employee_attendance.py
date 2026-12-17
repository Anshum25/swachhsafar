"""Employee attendance: office staff check in and out at a work location, apart from journeys.

Revision ID: 0059
Revises: 0058

New tables (app/models/employee_attendance.py):
  work_locations            a manager's work locations: a point and a radius in metres
  work_location_employees   who may check in at which location
  employee_attendance       one row per employee per working day: check-in and check-out, each with a selfie and
                            the device's location and distance from the location's point

New role 10 "Employee" (catalog.EMPLOYEE_GRANTS): checks in and out, nothing more. Not journey crew.

New module `employee_attendance` (app/models/clients.GATEABLE_MODULES). Sold on its own, so unlike 0032 it is NOT
switched on for any existing client: the Super Admin ticks it for the offices that buy it.

New permissions (the catalog in app/security/catalog.py is the source; this migration is its snapshot):
  employee_attendance.submit             Super Admin, Admin, Employee
  employee_attendance.read               Super Admin, Admin, Division Manager, Manager
  employee_attendance.locations.manage   Super Admin, Admin, Division Manager, Manager
As in 0032 they are inserted only where missing: 0002 seeds the live catalog, so a database created after this
commit already holds them.

media_objects.kind gains employee_photo (VARCHAR(24) without a CHECK, so no schema change).

Downgrade drops the tables (their photos' files stay in storage) and refuses while a user holds the Employee role.
"""
import uuid

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0059"
down_revision = "0058"
branch_labels = None
depends_on = None

JSONType = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")

NEW_PERMISSIONS = [
    ("employee_attendance.submit", "employee_attendance", "Check in and out at your work location"),
    ("employee_attendance.read", "employee_attendance", "View employee attendance and its report"),
    ("employee_attendance.locations.manage", "employee_attendance", "Manage work locations and who checks in at them"),
]
_ALL = [c for c, _, _ in NEW_PERMISSIONS]
_MANAGE = ["employee_attendance.read", "employee_attendance.locations.manage"]
# 1 Super Admin, 2 Admin, 3 Manager, 7 Division Manager, 10 Employee (with media.upload, for the selfie).
NEW_GRANTS = {1: _ALL, 2: _ALL, 3: _MANAGE, 7: _MANAGE, 10: ["employee_attendance.submit", "media.upload"]}


def _timestamps() -> list[sa.Column]:
    return [
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    ]


def _capture(prefix: str, required: bool) -> list[sa.Column]:
    n = not required
    return [
        sa.Column(f"{prefix}_at", sa.DateTime(timezone=True), nullable=n),
        sa.Column(f"{prefix}_device_at", sa.DateTime(timezone=True), nullable=n),
        sa.Column(f"{prefix}_latitude", sa.Numeric(9, 6), nullable=n),
        sa.Column(f"{prefix}_longitude", sa.Numeric(9, 6), nullable=n),
        sa.Column(f"{prefix}_accuracy_m", sa.Numeric(8, 2), nullable=True),
        sa.Column(f"{prefix}_location_name", sa.String(length=300), nullable=True),
        sa.Column(f"{prefix}_distance_m", sa.Float(), nullable=n),
        sa.Column(f"{prefix}_photo_media_id", sa.Uuid(), nullable=n),
        sa.Column(f"{prefix}_security", JSONType, nullable=True),
        sa.Column(f"{prefix}_flags", JSONType, nullable=True),
    ]


def upgrade() -> None:
    op.create_table(
        "work_locations",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("division_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("address", sa.String(length=300), nullable=True),
        sa.Column("latitude", sa.Numeric(9, 6), nullable=False),
        sa.Column("longitude", sa.Numeric(9, 6), nullable=False),
        sa.Column("radius_m", sa.Integer(), nullable=False),
        sa.Column("active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("created_by_id", sa.Uuid(), nullable=True),
        sa.Column("updated_by_id", sa.Uuid(), nullable=True),
        *_timestamps(),
        sa.CheckConstraint("radius_m >= 10 AND radius_m <= 5000", name=op.f("ck_work_locations_radius_range")),
        sa.ForeignKeyConstraint(["division_id"], ["divisions.id"], name=op.f("fk_work_locations_division_id_divisions")),
        sa.ForeignKeyConstraint(["created_by_id"], ["users.id"], name=op.f("fk_work_locations_created_by_id_users")),
        sa.ForeignKeyConstraint(["updated_by_id"], ["users.id"], name=op.f("fk_work_locations_updated_by_id_users")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_work_locations")),
        sa.UniqueConstraint("division_id", "name", name=op.f("uq_work_locations_division_id_name")),
    )
    op.create_index(op.f("ix_work_locations_division_id"), "work_locations", ["division_id"])
    op.create_index(op.f("ix_work_locations_updated_at"), "work_locations", ["updated_at"])

    op.create_table(
        "work_location_employees",
        sa.Column("location_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("assigned_by_id", sa.Uuid(), nullable=True),
        *_timestamps(),
        sa.ForeignKeyConstraint(["location_id"], ["work_locations.id"],
                                name=op.f("fk_work_location_employees_location_id_work_locations"), ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name=op.f("fk_work_location_employees_user_id_users"), ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["assigned_by_id"], ["users.id"], name=op.f("fk_work_location_employees_assigned_by_id_users")),
        sa.PrimaryKeyConstraint("location_id", "user_id", name=op.f("pk_work_location_employees")),
    )
    op.create_index(op.f("ix_work_location_employees_user_id"), "work_location_employees", ["user_id"])
    op.create_index(op.f("ix_work_location_employees_updated_at"), "work_location_employees", ["updated_at"])

    op.create_table(
        "employee_attendance",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("division_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("location_id", sa.Uuid(), nullable=False),
        sa.Column("work_date", sa.Date(), nullable=False),
        sa.Column("device_id", sa.String(length=64), nullable=True),
        *_capture("check_in", True),
        *_capture("check_out", False),
        *_timestamps(),
        sa.ForeignKeyConstraint(["division_id"], ["divisions.id"], name=op.f("fk_employee_attendance_division_id_divisions")),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name=op.f("fk_employee_attendance_user_id_users")),
        sa.ForeignKeyConstraint(["location_id"], ["work_locations.id"], name=op.f("fk_employee_attendance_location_id_work_locations")),
        sa.ForeignKeyConstraint(["check_in_photo_media_id"], ["media_objects.id"],
                                name=op.f("fk_employee_attendance_check_in_photo_media_id_media_objects")),
        sa.ForeignKeyConstraint(["check_out_photo_media_id"], ["media_objects.id"],
                                name=op.f("fk_employee_attendance_check_out_photo_media_id_media_objects")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_employee_attendance")),
        sa.UniqueConstraint("user_id", "work_date", name=op.f("uq_employee_attendance_user_id_work_date")),
        sa.UniqueConstraint("check_in_photo_media_id", name=op.f("uq_employee_attendance_check_in_photo_media_id")),
        sa.UniqueConstraint("check_out_photo_media_id", name=op.f("uq_employee_attendance_check_out_photo_media_id")),
    )
    for column in ("division_id", "user_id", "location_id", "work_date", "updated_at"):
        op.create_index(op.f(f"ix_employee_attendance_{column}"), "employee_attendance", [column])

    bind = op.get_bind()
    roles = sa.table("roles", sa.column("id", sa.Integer), sa.column("code", sa.String), sa.column("name", sa.String),
                     sa.column("level", sa.Integer))
    if not bind.scalar(sa.text("SELECT count(*) FROM roles WHERE id = 10")):
        op.bulk_insert(roles, [dict(id=10, code="employee", name="Employee", level=5)])

    perms = sa.table("permissions", sa.column("code", sa.String), sa.column("module", sa.String), sa.column("description", sa.String))
    grants = sa.table("role_permissions", sa.column("id", sa.Uuid), sa.column("role_id", sa.Integer),
                      sa.column("permission_code", sa.String), sa.column("division_id", sa.Uuid), sa.column("effect", sa.String))
    existing_perms = set(bind.scalars(sa.text("SELECT code FROM permissions")))
    missing = [dict(code=c, module=m, description=d) for c, m, d in NEW_PERMISSIONS if c not in existing_perms]
    if missing:
        op.bulk_insert(perms, missing)
    existing_grants = set(bind.execute(sa.text(
        "SELECT role_id, permission_code FROM role_permissions "
        "WHERE division_id IS NULL AND client_id IS NULL AND division_kind IS NULL")).all())
    new_grants = [dict(id=uuid.uuid4(), role_id=role, permission_code=code, division_id=None, effect="allow")
                  for role, codes in NEW_GRANTS.items() for code in codes if (role, code) not in existing_grants]
    if new_grants:
        op.bulk_insert(grants, new_grants)


def downgrade() -> None:
    bind = op.get_bind()
    if bind.scalar(sa.text("SELECT count(*) FROM users WHERE role_id = 10")):
        raise RuntimeError("users still hold the Employee role: give them another role before downgrading")
    codes = tuple(c for c, _, _ in NEW_PERMISSIONS)
    for table, column in (("role_permissions", "permission_code"), ("permissions", "code")):
        bind.execute(sa.text(f"DELETE FROM {table} WHERE {column} IN :codes").bindparams(
            sa.bindparam("codes", value=codes, expanding=True)))
    bind.execute(sa.text("DELETE FROM role_permissions WHERE role_id = 10"))
    bind.execute(sa.text("DELETE FROM roles WHERE id = 10"))
    op.drop_table("employee_attendance")
    op.drop_table("work_location_employees")
    op.drop_table("work_locations")
    # The older code has no rule for this kind. Its files stay in storage; only the rows go.
    bind.execute(sa.text("DELETE FROM media_objects WHERE kind = 'employee_photo'"))
