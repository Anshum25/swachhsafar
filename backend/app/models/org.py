import uuid
from datetime import date, datetime
from enum import IntEnum, StrEnum

from sqlalchemy import (
    JSON,
    Boolean,
    CheckConstraint,
    Date,
    Enum,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, Timestamps, UUIDPk, TZDateTime, str_enum

JSONType = JSON().with_variant(JSONB(), "postgresql")


class RoleId(IntEnum):
    SUPER_ADMIN = 1
    ADMIN = 2
    MANAGER = 3
    SUPERVISOR = 4
    JANITOR = 5
    CONTRACTOR = 6
    # Appended, not inserted: ids are stored everywhere. Ranks between Admin and Manager (catalog.ROLES).
    DIVISION_MANAGER = 7
    # AC coach attendants (migration 0054): work as a Janitor and as a Supervisor do (catalog.SUPERVISOR_ROLES).
    ACCA = 8
    ACCA_SUPERVISOR = 9
    # Office staff of the Employee attendance module (migration 0059): check in and out at a work location. Not
    # journey crew, so never offered as a journey's EHK or staff.
    EMPLOYEE = 10


class UserStatus(StrEnum):
    ACTIVE = "active"
    INACTIVE = "inactive"
    DELETED = "deleted"


class PermissionEffect(StrEnum):
    ALLOW = "allow"
    DENY = "deny"


class DivisionKind(StrEnum):
    """An office has one headquarters and its stations; role rights can target every division of one kind."""

    HEADQUARTERS = "headquarters"
    STATION = "station"


class Division(UUIDPk, Timestamps, Base):
    __tablename__ = "divisions"
    # One division per railway station per office; divisions that are not a station (NULL) never collide.
    __table_args__ = (Index("uq_divisions_client_station", "client_id", "station_code", unique=True),)

    code: Mapped[str] = mapped_column(String(16), unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # The client (office) this division belongs to: whose wallet its journeys spend and whose module
    # subscription its users see. Every division has one; migration 0011 created a client for the
    # divisions that existed before clients did.
    client_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("clients.id"), nullable=False, index=True)
    kind: Mapped[DivisionKind] = mapped_column(
        str_enum(DivisionKind, 12), nullable=False, default=DivisionKind.STATION, server_default="station"
    )
    # The railway station this division stands for (railway_stations.code), when it was set up from one.
    station_code: Mapped[str | None] = mapped_column(String(8))
    # Deleted by the Super Admin (migration 0062): out of every list and scope, inactive; the row stays because
    # its records name it (services/org.delete_division).
    deleted_at: Mapped[datetime | None] = mapped_column(TZDateTime())

    # lazy="select": a Division is loaded on every authenticated request (through User.division), and the
    # client is not needed there. The two places that do need it ask for it by name: Principal.modules_in
    # selects enabled_modules directly, and services/clients.py joins explicitly.
    client: Mapped["Client"] = relationship(back_populates="divisions", lazy="select")  # noqa: F821


class Role(Base):
    __tablename__ = "roles"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=False)
    code: Mapped[str] = mapped_column(String(32), unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String(50), nullable=False)
    level: Mapped[int] = mapped_column(Integer, nullable=False)


class Permission(Base):
    __tablename__ = "permissions"

    code: Mapped[str] = mapped_column(String(64), primary_key=True)
    module: Mapped[str] = mapped_column(String(32), nullable=False)
    description: Mapped[str] = mapped_column(String(200), nullable=False)


class RolePermission(UUIDPk, Timestamps, Base):
    """A grant's scope is one of: global (all NULL), one office (client_id), every division of one kind in one
    office (client_id + division_kind) or one division (division_id). The most specific wins: division, then
    kind, then office, then global (migrations 0014, 0015)."""

    __tablename__ = "role_permissions"
    __table_args__ = (
        Index(
            "uq_role_permissions_scope",
            "role_id",
            "permission_code",
            "client_id",
            "division_kind",
            "division_id",
            unique=True,
            postgresql_nulls_not_distinct=True,
        ),
        CheckConstraint("client_id IS NULL OR division_id IS NULL", name="one_scope"),
        CheckConstraint("division_kind IS NULL OR (client_id IS NOT NULL AND division_id IS NULL)", name="kind_scope"),
    )

    role_id: Mapped[int] = mapped_column(ForeignKey("roles.id"), nullable=False)
    permission_code: Mapped[str] = mapped_column(ForeignKey("permissions.code"), nullable=False)
    client_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("clients.id"), nullable=True)
    division_kind: Mapped[DivisionKind | None] = mapped_column(str_enum(DivisionKind, 12), nullable=True)
    division_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("divisions.id"), nullable=True)
    effect: Mapped[PermissionEffect] = mapped_column(
        Enum(PermissionEffect, native_enum=False, length=8, values_callable=lambda e: [m.value for m in e]),
        nullable=False,
        default=PermissionEffect.ALLOW,
    )


class User(UUIDPk, Timestamps, Base):
    __tablename__ = "users"
    __table_args__ = (
        Index("uq_users_emp_id_live", "emp_id", unique=True, postgresql_where=text("status <> 'deleted'"), sqlite_where=text("status <> 'deleted'")),
        Index("uq_users_email_live", func.lower(text("email")), unique=True, postgresql_where=text("status <> 'deleted' AND email IS NOT NULL"), sqlite_where=text("status <> 'deleted' AND email IS NOT NULL")),
        Index("uq_users_mobile_live", "mobile", unique=True, postgresql_where=text("status <> 'deleted' AND mobile IS NOT NULL"), sqlite_where=text("status <> 'deleted' AND mobile IS NOT NULL")),
        Index("uq_users_username_live", func.lower(text("username")), unique=True, postgresql_where=text("status <> 'deleted' AND username IS NOT NULL"), sqlite_where=text("status <> 'deleted' AND username IS NOT NULL")),
        CheckConstraint("mobile IS NULL OR mobile ~ '^[6-9][0-9]{9}$'", name="mobile_format"),
    )

    # The Firebase Authentication account this employee used before sign-in moved to PostgreSQL. History only:
    # nothing authenticates with it any more.
    firebase_uid: Mapped[str | None] = mapped_column(String(128), unique=True, nullable=True)
    emp_id: Mapped[str] = mapped_column(String(32), nullable=False)
    # Signs in with the password, as the Employee ID and email do. Lower case; the mobile number unless another
    # was chosen (app/services/usernames.py).
    username: Mapped[str | None] = mapped_column(String(50))
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    name_hindi: Mapped[str | None] = mapped_column(String(100))
    email: Mapped[str | None] = mapped_column(String(254))
    mobile: Mapped[str | None] = mapped_column(String(10))
    gender: Mapped[str | None] = mapped_column(String(1))
    designation: Mapped[str | None] = mapped_column(String(100))
    lang: Mapped[str] = mapped_column(String(5), nullable=False, default="en")
    role_id: Mapped[int] = mapped_column(ForeignKey("roles.id"), nullable=False, index=True)
    division_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("divisions.id"), nullable=False, index=True)
    status: Mapped[UserStatus] = mapped_column(
        Enum(UserStatus, native_enum=False, length=10, values_callable=lambda e: [m.value for m in e]),
        nullable=False,
        default=UserStatus.ACTIVE,
        index=True,
    )
    deleted_at: Mapped[datetime | None] = mapped_column(TZDateTime())
    created_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    # The employee's photo (media kind profile_photo, migration 0079): on their profile and beside their name in the
    # attendance reports. use_alter: media_objects already refers to users (its owner), so the two tables form a cycle.
    photo_media_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("media_objects.id", use_alter=True))

    role: Mapped[Role] = relationship(lazy="joined")
    division: Mapped[Division] = relationship(lazy="joined")
    kyc: Mapped["EmployeeKyc | None"] = relationship(back_populates="user", uselist=False)
    # The employee's sign-in and biometric registrations, all keyed by users.id. Loaded only when read
    # (list endpoints load them in bulk with selectinload).
    credential: Mapped["UserCredential | None"] = relationship(uselist=False, lazy="select", viewonly=True)
    face_enrollment: Mapped["FaceEnrollment | None"] = relationship(
        uselist=False, lazy="select", viewonly=True, foreign_keys="FaceEnrollment.user_id")
    fingerprint_enrollment: Mapped["FingerprintEnrollment | None"] = relationship(
        uselist=False, lazy="select", viewonly=True, foreign_keys="FingerprintEnrollment.user_id")

    # Further stations the employee works in besides the home one (users.division_id). Removed rows stay,
    # inactive, for the record.
    assignments: Mapped[list["UserDivision"]] = relationship(
        lazy="select", viewonly=True, foreign_keys="UserDivision.user_id",
        primaryjoin="and_(User.id == UserDivision.user_id, UserDivision.is_active.is_(True))")

    @property
    def division_ids(self) -> list[uuid.UUID]:
        """Every station the employee works in: the home one first, then the assigned ones."""
        extra = sorted((a.division_id for a in self.assignments if a.division_id != self.division_id), key=str)
        return [self.division_id, *extra]

    @property
    def password_set(self) -> bool:
        return self.credential is not None

    @property
    def face_enrolled(self) -> bool:
        return self.face_enrollment is not None

    @property
    def fingerprint_enrolled(self) -> bool:
        return self.fingerprint_enrollment is not None


class EmployeeKyc(Timestamps, Base):
    """Restricted employee identity data. Readable only with users.kyc.read."""

    __tablename__ = "employee_kyc"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    father_name: Mapped[str | None] = mapped_column(String(100))
    birth_date: Mapped[date | None] = mapped_column(Date)
    first_engaged_on: Mapped[date | None] = mapped_column(Date)
    rail_reg_id: Mapped[str | None] = mapped_column(String(32))
    aadhaar_last4: Mapped[str | None] = mapped_column(String(4))
    education: Mapped[str | None] = mapped_column(String(100))
    address: Mapped[str | None] = mapped_column(Text)
    documents: Mapped[dict] = mapped_column(JSONType, nullable=False, default=dict)

    user: Mapped[User] = relationship(back_populates="kyc")


class ChargeMap(UUIDPk, Timestamps, Base):
    """Temporary charge: the user acts with their own role in another division for a date range."""

    __tablename__ = "charge_maps"
    __table_args__ = (CheckConstraint("from_date <= to_date", name="date_range"),)

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    division_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("divisions.id"), nullable=False)
    from_date: Mapped[date] = mapped_column(Date, nullable=False)
    to_date: Mapped[date] = mapped_column(Date, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_by_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), nullable=False)


class UserDivision(UUIDPk, Timestamps, Base):
    """A further station an employee works in, besides the home one (users.division_id stays the home: employee
    ID, wallet and biometric records belong there). Unlike a ChargeMap it has no end date. Removing it sets
    is_active false; records made in that station keep their division_id."""

    __tablename__ = "user_divisions"
    __table_args__ = (UniqueConstraint("user_id", "division_id", name="uq_user_divisions_user_id"),)

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    division_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("divisions.id"), nullable=False, index=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    assigned_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))


class DivisionPolicy(Timestamps, Base):
    """Division-specific operational rules. Stored as validated JSON (see schemas.policy.PolicySettings)."""

    __tablename__ = "division_policies"

    division_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("divisions.id"), primary_key=True)
    settings: Mapped[dict] = mapped_column(JSONType, nullable=False, default=dict)
    updated_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))


class AuditLog(UUIDPk, Base):
    __tablename__ = "audit_logs"
    __table_args__ = (Index("ix_audit_logs_entity", "entity_type", "entity_id"),)

    created_at: Mapped[datetime] = mapped_column(TZDateTime(), server_default=func.now(), nullable=False, index=True)
    actor_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"), index=True)
    division_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("divisions.id"), index=True)
    action: Mapped[str] = mapped_column(String(64), nullable=False)
    entity_type: Mapped[str] = mapped_column(String(64), nullable=False)
    entity_id: Mapped[str] = mapped_column(String(64), nullable=False)
    changes: Mapped[dict] = mapped_column(JSONType, nullable=False, default=dict)


__all__ = [
    "AuditLog",
    "ChargeMap",
    "Division",
    "DivisionKind",
    "DivisionPolicy",
    "EmployeeKyc",
    "Permission",
    "PermissionEffect",
    "Role",
    "RoleId",
    "RolePermission",
    "User",
    "UserStatus",
]
