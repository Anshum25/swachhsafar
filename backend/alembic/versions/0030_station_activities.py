"""Station activities: garbage collection and carriage watering at a train's stations.

Revision ID: 0030
Revises: 0029

New tables (app/models/station_activities.py):
  train_activities          the activity switched on for a train, and whether remarks are required
  train_activity_stations   the train's route stations the activity applies to (Train Master)
  journey_station_tasks     a journey's own station list per activity, from both its trains' configuration
  station_activity_records  what the crew captured at a station (device-generated id, location, remarks)
  station_activity_photos   the 1..5 photos of a record

media_objects.kind gains garbage_photo and watering_photo. The column is a VARCHAR(24) without a CHECK
(native_enum=False, as created by 0001), so the new values need no schema change.

New modules `garbage` and `watering` (app/models/clients.GATEABLE_MODULES) are switched on for every existing
client. That changes nothing anyone sees: an activity appears only on trains an administrator has set it up
for, and no train has been.

New permissions (the catalog in app/security/catalog.py is the source; this migration is its snapshot):
  garbage.config.manage / watering.config.manage   Super Admin, Admin, Manager
  garbage.submit / watering.submit                 Super Admin, Admin, Supervisor/EHK, Janitor
  garbage.read / watering.read                     every role
As in 0011 they are inserted only where missing: 0002 seeds the live catalog, so a database created after
this commit already holds them.
"""
import json
import uuid

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0030"
down_revision = "0029"
branch_labels = None
depends_on = None

JSONType = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")
ACTIVITY = sa.String(length=10)
MODULES = ["garbage", "watering"]

NEW_PERMISSIONS = [
    ("garbage.config.manage", "garbage", "Switch garbage collection on for trains and choose its stations"),
    ("garbage.submit", "garbage", "Record garbage collection at a journey's stations"),
    ("garbage.read", "garbage", "View garbage collection records and reports"),
    ("watering.config.manage", "watering", "Switch carriage watering on for trains and choose its stations"),
    ("watering.submit", "watering", "Record carriage watering at a journey's stations"),
    ("watering.read", "watering", "View carriage watering records and reports"),
]

# role_id -> the new permissions that role is granted (1 Super Admin, 2 Admin, 3 Manager, 4 Supervisor/EHK,
# 5 Janitor, 6 Contractor).
_ALL = [c for c, _, _ in NEW_PERMISSIONS]
_READ = ["garbage.read", "watering.read"]
_SUBMIT = ["garbage.submit", "watering.submit"]
_CONFIG = ["garbage.config.manage", "watering.config.manage"]
NEW_GRANTS = {1: _ALL, 2: _ALL, 3: _CONFIG + _READ, 4: _SUBMIT + _READ, 5: _SUBMIT + _READ, 6: _READ}


def _timestamps() -> list[sa.Column]:
    return [
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    ]


def _activity_check(table: str) -> sa.CheckConstraint:
    return sa.CheckConstraint("activity_type IN ('garbage', 'watering')", name=op.f(f"ck_{table}_activitytype"))


def upgrade() -> None:
    op.create_table(
        "train_activities",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("train_id", sa.Uuid(), nullable=False),
        sa.Column("activity_type", ACTIVITY, nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("remarks_required", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("updated_by_id", sa.Uuid(), nullable=True),
        *_timestamps(),
        _activity_check("train_activities"),
        sa.ForeignKeyConstraint(["train_id"], ["trains.id"], name=op.f("fk_train_activities_train_id_trains"),
                                ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["updated_by_id"], ["users.id"], name=op.f("fk_train_activities_updated_by_id_users")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_train_activities")),
        sa.UniqueConstraint("train_id", "activity_type", name=op.f("uq_train_activities_train_id")),
    )
    op.create_index(op.f("ix_train_activities_updated_at"), "train_activities", ["updated_at"])

    op.create_table(
        "train_activity_stations",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("train_id", sa.Uuid(), nullable=False),
        sa.Column("activity_type", ACTIVITY, nullable=False),
        sa.Column("station_code", sa.String(length=8), nullable=False),
        sa.Column("seq", sa.Integer(), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.true()),
        *_timestamps(),
        _activity_check("train_activity_stations"),
        sa.CheckConstraint("seq >= 1", name=op.f("ck_train_activity_stations_seq_positive")),
        sa.ForeignKeyConstraint(["train_id"], ["trains.id"], name=op.f("fk_train_activity_stations_train_id_trains"),
                                ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_train_activity_stations")),
        sa.UniqueConstraint("train_id", "activity_type", "station_code", name=op.f("uq_train_activity_stations_train_id")),
    )
    op.create_index(op.f("ix_train_activity_stations_train_id"), "train_activity_stations", ["train_id"])
    op.create_index(op.f("ix_train_activity_stations_updated_at"), "train_activity_stations", ["updated_at"])

    op.create_table(
        "journey_station_tasks",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("journey_id", sa.Uuid(), nullable=False),
        sa.Column("activity_type", ACTIVITY, nullable=False),
        sa.Column("direction", sa.Integer(), nullable=False),
        sa.Column("train_id", sa.Uuid(), nullable=True),
        sa.Column("train_no", sa.String(length=15), nullable=False),
        sa.Column("station_code", sa.String(length=8), nullable=False),
        sa.Column("station_name", sa.String(length=120), nullable=True),
        sa.Column("seq", sa.Integer(), nullable=False),
        sa.Column("planned_date", sa.Date(), nullable=True),
        sa.Column("planned_arrival", sa.Time(), nullable=True),
        sa.Column("planned_departure", sa.Time(), nullable=True),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.true()),
        *_timestamps(),
        _activity_check("journey_station_tasks"),
        sa.CheckConstraint("direction IN (1, 2)", name=op.f("ck_journey_station_tasks_direction_kind")),
        sa.CheckConstraint("seq >= 1", name=op.f("ck_journey_station_tasks_seq_positive")),
        sa.ForeignKeyConstraint(["journey_id"], ["journeys.id"], name=op.f("fk_journey_station_tasks_journey_id_journeys"),
                                ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["train_id"], ["trains.id"], name=op.f("fk_journey_station_tasks_train_id_trains"),
                                ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_journey_station_tasks")),
        sa.UniqueConstraint("journey_id", "activity_type", "direction", "station_code",
                            name=op.f("uq_journey_station_tasks_journey_id")),
    )
    op.create_index("ix_journey_station_tasks_journey_activity", "journey_station_tasks",
                    ["journey_id", "activity_type", "seq"])
    op.create_index(op.f("ix_journey_station_tasks_updated_at"), "journey_station_tasks", ["updated_at"])

    op.create_table(
        "station_activity_records",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("division_id", sa.Uuid(), nullable=False),
        sa.Column("journey_id", sa.Uuid(), nullable=False),
        sa.Column("task_id", sa.Uuid(), nullable=False),
        sa.Column("activity_type", ACTIVITY, nullable=False),
        sa.Column("station_code", sa.String(length=8), nullable=False),
        sa.Column("remarks", sa.String(length=500), nullable=True),
        sa.Column("device_timestamp", sa.DateTime(timezone=True), nullable=False),
        sa.Column("server_timestamp", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("latitude", sa.Numeric(9, 6), nullable=True),
        sa.Column("longitude", sa.Numeric(9, 6), nullable=True),
        sa.Column("gps_accuracy_m", sa.Numeric(8, 2), nullable=True),
        sa.Column("gps_timestamp", sa.DateTime(timezone=True), nullable=True),
        sa.Column("location_status", sa.String(length=12), nullable=False),
        sa.Column("station_distance_m", sa.Numeric(10, 1), nullable=True),
        sa.Column("risk_flags", JSONType, nullable=True),
        sa.Column("device_id", sa.String(length=64), nullable=True),
        sa.Column("created_by_id", sa.Uuid(), nullable=False),
        sa.Column("sync_op_id", sa.Uuid(), nullable=True),
        sa.Column("payload_hash", sa.String(length=64), nullable=False),
        *_timestamps(),
        _activity_check("station_activity_records"),
        sa.CheckConstraint("location_status IN ('ok', 'denied', 'unavailable')",
                           name=op.f("ck_station_activity_records_locationstatus")),
        sa.CheckConstraint("latitude IS NULL OR (latitude >= -90 AND latitude <= 90)",
                           name=op.f("ck_station_activity_records_latitude_range")),
        sa.CheckConstraint("longitude IS NULL OR (longitude >= -180 AND longitude <= 180)",
                           name=op.f("ck_station_activity_records_longitude_range")),
        sa.CheckConstraint("(location_status = 'ok') = (latitude IS NOT NULL AND longitude IS NOT NULL)",
                           name=op.f("ck_station_activity_records_location_matches_status")),
        sa.ForeignKeyConstraint(["division_id"], ["divisions.id"], name=op.f("fk_station_activity_records_division_id_divisions")),
        sa.ForeignKeyConstraint(["journey_id"], ["journeys.id"], name=op.f("fk_station_activity_records_journey_id_journeys")),
        sa.ForeignKeyConstraint(["task_id"], ["journey_station_tasks.id"],
                                name=op.f("fk_station_activity_records_task_id_journey_station_tasks")),
        sa.ForeignKeyConstraint(["created_by_id"], ["users.id"], name=op.f("fk_station_activity_records_created_by_id_users")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_station_activity_records")),
    )
    op.create_index(op.f("ix_station_activity_records_division_id"), "station_activity_records", ["division_id"])
    op.create_index(op.f("ix_station_activity_records_task_id"), "station_activity_records", ["task_id"])
    op.create_index(op.f("ix_station_activity_records_created_by_id"), "station_activity_records", ["created_by_id"])
    op.create_index(op.f("ix_station_activity_records_updated_at"), "station_activity_records", ["updated_at"])
    op.create_index("ix_station_activity_records_journey_activity_station", "station_activity_records",
                    ["journey_id", "activity_type", "station_code"])
    op.create_index("ix_station_activity_records_division_device_ts", "station_activity_records",
                    ["division_id", "device_timestamp"])

    op.create_table(
        "station_activity_photos",
        sa.Column("record_id", sa.Uuid(), nullable=False),
        sa.Column("media_id", sa.Uuid(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.CheckConstraint("position >= 1 AND position <= 5", name=op.f("ck_station_activity_photos_position_range")),
        sa.ForeignKeyConstraint(["record_id"], ["station_activity_records.id"],
                                name=op.f("fk_station_activity_photos_record_id_station_activity_records"), ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["media_id"], ["media_objects.id"], name=op.f("fk_station_activity_photos_media_id_media_objects")),
        sa.PrimaryKeyConstraint("record_id", "media_id", name=op.f("pk_station_activity_photos")),
        sa.UniqueConstraint("media_id", name=op.f("uq_station_activity_photos_media_id")),
        sa.UniqueConstraint("record_id", "position", name=op.f("uq_station_activity_photos_record_id")),
    )

    bind = op.get_bind()
    _set_modules(bind, add=True)

    # ---- permission catalog (only where missing; see the docstring) ---------------------------------------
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
    # created_at/updated_at come from their server defaults (bulk_insert cannot bind now(); see 0011).
    new_grants = [dict(id=uuid.uuid4(), role_id=role, permission_code=code, division_id=None, effect="allow")
                  for role, codes in NEW_GRANTS.items() for code in codes if (role, code) not in existing_grants]
    if new_grants:
        op.bulk_insert(grants, new_grants)


def _set_modules(bind, *, add: bool) -> None:
    """Adds the station activity modules to (or removes them from) every client's subscription."""
    rows = bind.execute(sa.text("SELECT id, enabled_modules FROM clients")).all()
    clients = sa.table("clients", sa.column("id", sa.Uuid), sa.column("enabled_modules", JSONType))
    for cid, modules in rows:
        current = json.loads(modules) if isinstance(modules, str) else list(modules or [])
        wanted = [*current, *(m for m in MODULES if m not in current)] if add else [m for m in current if m not in MODULES]
        if wanted != current:
            bind.execute(sa.update(clients).where(clients.c.id == cid).values(enabled_modules=wanted))


def downgrade() -> None:
    bind = op.get_bind()
    codes = tuple(c for c, _, _ in NEW_PERMISSIONS)
    for table, column in (("role_permissions", "permission_code"), ("permissions", "code")):
        bind.execute(sa.text(f"DELETE FROM {table} WHERE {column} IN :codes").bindparams(
            sa.bindparam("codes", value=codes, expanding=True)))
    _set_modules(bind, add=False)
    op.drop_table("station_activity_photos")
    # The older code has no rule for these kinds. Their files stay in storage; only the rows go.
    bind.execute(sa.text("DELETE FROM media_objects WHERE kind IN ('garbage_photo', 'watering_photo')"))
    op.drop_table("station_activity_records")
    op.drop_table("journey_station_tasks")
    op.drop_table("train_activity_stations")
    op.drop_table("train_activities")
