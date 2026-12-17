"""Employee attendance (migration 0059): office staff checking in and out at a work location, apart from journeys.

- work_locations: places a manager sets up in Master data, each a point (latitude, longitude) and a radius in metres.
- work_location_employees: who may check in at which location. An employee checks in only within one of theirs.
- employee_attendance: one row per employee per working day (work_date, India time, of the check-in). Check-in and
  check-out each carry a selfie, the device's location and its distance from the location's point, worked out by the
  server. The id is generated on the device and is the idempotency key, as for every captured record.

A check-in stays open for check-out for OPEN_HOURS, so a shift that ends after midnight can still be closed; after
that it is a missed check-out, and the next day's check-in opens.
"""

import uuid
from datetime import date, datetime

from sqlalchemy import Boolean, CheckConstraint, Date, Float, ForeignKey, Integer, Numeric, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, Timestamps, TZDateTime, UUIDPk
from app.models.org import JSONType

DEFAULT_RADIUS_M = 100
MIN_RADIUS_M = 10
MAX_RADIUS_M = 5000
OPEN_HOURS = 20


class WorkLocation(UUIDPk, Timestamps, Base):
    __tablename__ = "work_locations"
    __table_args__ = (
        UniqueConstraint("division_id", "name"),
        CheckConstraint(f"radius_m >= {MIN_RADIUS_M} AND radius_m <= {MAX_RADIUS_M}", name="radius_range"),
    )

    division_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("divisions.id"), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    address: Mapped[str | None] = mapped_column(String(300))
    latitude: Mapped[float] = mapped_column(Numeric(9, 6, asdecimal=False), nullable=False)
    longitude: Mapped[float] = mapped_column(Numeric(9, 6, asdecimal=False), nullable=False)
    radius_m: Mapped[int] = mapped_column(Integer, nullable=False, default=DEFAULT_RADIUS_M)
    active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="1")
    created_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    updated_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))


class WorkLocationEmployee(Timestamps, Base):
    __tablename__ = "work_location_employees"

    location_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("work_locations.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True)
    assigned_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))


class EmployeeAttendance(UUIDPk, Timestamps, Base):
    __tablename__ = "employee_attendance"
    # One row per employee per work location per day (migration 0060): two locations, two check-ins.
    __table_args__ = (UniqueConstraint("user_id", "location_id", "work_date"),)

    division_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("divisions.id"), nullable=False, index=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    location_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("work_locations.id"), nullable=False, index=True)
    work_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    device_id: Mapped[str | None] = mapped_column(String(64))

    check_in_at: Mapped[datetime] = mapped_column(TZDateTime(), nullable=False)
    check_in_device_at: Mapped[datetime] = mapped_column(TZDateTime(), nullable=False)
    check_in_latitude: Mapped[float] = mapped_column(Numeric(9, 6, asdecimal=False), nullable=False)
    check_in_longitude: Mapped[float] = mapped_column(Numeric(9, 6, asdecimal=False), nullable=False)
    check_in_accuracy_m: Mapped[float | None] = mapped_column(Numeric(8, 2, asdecimal=False))
    check_in_location_name: Mapped[str | None] = mapped_column(String(300))
    check_in_distance_m: Mapped[float] = mapped_column(Float, nullable=False)
    check_in_photo_media_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("media_objects.id"), nullable=False, unique=True)
    check_in_security: Mapped[dict | None] = mapped_column(JSONType)
    check_in_flags: Mapped[list | None] = mapped_column(JSONType)

    check_out_at: Mapped[datetime | None] = mapped_column(TZDateTime())
    check_out_device_at: Mapped[datetime | None] = mapped_column(TZDateTime())
    check_out_latitude: Mapped[float | None] = mapped_column(Numeric(9, 6, asdecimal=False))
    check_out_longitude: Mapped[float | None] = mapped_column(Numeric(9, 6, asdecimal=False))
    check_out_accuracy_m: Mapped[float | None] = mapped_column(Numeric(8, 2, asdecimal=False))
    check_out_location_name: Mapped[str | None] = mapped_column(String(300))
    check_out_distance_m: Mapped[float | None] = mapped_column(Float)
    check_out_photo_media_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("media_objects.id"), unique=True)
    check_out_security: Mapped[dict | None] = mapped_column(JSONType)
    check_out_flags: Mapped[list | None] = mapped_column(JSONType)
