"""Station activities: garbage collection and carriage watering at a train's stations (migration 0032).

Both activities work the same way and differ only by `activity_type`:

- train_activities: whether the activity is switched on for a train, and whether remarks are required.
- train_activity_stations: which of the train's route stations the activity applies to (Train Master).
- journey_station_tasks: a journey's own list of stations for each activity, taken from the configuration of
  both its trains (direction 1 = outbound train, 2 = the linked return train). The list follows Train Master
  until the journey's first record for that activity, then stays as it was (services/station_activities.py).
  A station dropped from the configuration is deactivated, never deleted, so a record captured offline
  against it still has its task. A task is done when a live record exists for it; that is counted, never stored.
- station_activity_records: what the crew captured at a station, with its location as the device found it.
  The id is generated on the device and is the idempotency key, as for every captured record.
- station_activity_photos: the 1..MAX_PHOTOS photos of a record (media_objects of kind garbage_photo or
  watering_photo).

Stations are railway codes (railway_stations.code, train_stops.station_code), checked against the train's
route rather than tied by a foreign key, as attendance stations are.
"""

import uuid
from datetime import date, datetime, time
from enum import StrEnum

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    Float,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Time,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, Timestamps, TZDateTime, UUIDPk, str_enum
from app.models.org import JSONType

# Photos per record, and the longest remark. The device holds the same numbers (src/database/captureRules.js).
MIN_PHOTOS = 1
MAX_PHOTOS = 5
REMARKS_MAX = 500


class ActivityType(StrEnum):
    """Also the name of the client module and the prefix of its permissions (garbage.submit, watering.read)."""

    GARBAGE = "garbage"
    WATERING = "watering"


class LocationStatus(StrEnum):
    OK = "ok"                    # a fix was taken when the photo was
    DENIED = "denied"            # the user refused location permission; the record is kept and flagged
    UNAVAILABLE = "unavailable"  # no fix could be had (no GPS, timeout); kept and flagged


class TrainActivity(UUIDPk, Timestamps, Base):
    __tablename__ = "train_activities"
    __table_args__ = (UniqueConstraint("train_id", "activity_type"),)

    train_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("trains.id", ondelete="CASCADE"), nullable=False)
    activity_type: Mapped[ActivityType] = mapped_column(str_enum(ActivityType, 10), nullable=False)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="0")
    remarks_required: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="0")
    updated_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))


class TrainActivityStation(UUIDPk, Timestamps, Base):
    __tablename__ = "train_activity_stations"
    __table_args__ = (
        UniqueConstraint("train_id", "activity_type", "station_code"),
        CheckConstraint("seq >= 1", name="seq_positive"),
    )

    train_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("trains.id", ondelete="CASCADE"), nullable=False, index=True)
    activity_type: Mapped[ActivityType] = mapped_column(str_enum(ActivityType, 10), nullable=False)
    station_code: Mapped[str] = mapped_column(String(8), nullable=False)
    # Position on the train's route when it was selected (route order); re-read from the route when tasks are made.
    seq: Mapped[int] = mapped_column(Integer, nullable=False)
    # A station taken off the list is kept inactive, so the configuration's history stays in the audit trail.
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="1")


class JourneyStationTask(UUIDPk, Timestamps, Base):
    __tablename__ = "journey_station_tasks"
    __table_args__ = (
        UniqueConstraint("journey_id", "activity_type", "direction", "station_code"),
        Index("ix_journey_station_tasks_journey_activity", "journey_id", "activity_type", "seq"),
        CheckConstraint("direction IN (1, 2)", name="direction_kind"),
        CheckConstraint("seq >= 1", name="seq_positive"),
    )

    journey_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("journeys.id", ondelete="CASCADE"), nullable=False)
    activity_type: Mapped[ActivityType] = mapped_column(str_enum(ActivityType, 10), nullable=False)
    # 1 = the journey's own train (outbound), 2 = its linked train (the return trip), as journey_legs.
    direction: Mapped[int] = mapped_column(Integer, nullable=False)
    train_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("trains.id", ondelete="SET NULL"))
    train_no: Mapped[str] = mapped_column(String(15), nullable=False)
    station_code: Mapped[str] = mapped_column(String(8), nullable=False)
    station_name: Mapped[str | None] = mapped_column(String(120))
    # Order on the journey: the outbound stations in route order, then the return ones.
    seq: Mapped[int] = mapped_column(Integer, nullable=False)
    # From the leg's timetable snapshot (journey_legs.stops), when the timetable is known.
    planned_date: Mapped[date | None] = mapped_column(Date)
    planned_arrival: Mapped[time | None] = mapped_column(Time)
    planned_departure: Mapped[time | None] = mapped_column(Time)
    # The halt just before this station on the leg (migration 0033): the crew's phones alert when the train
    # reaches it (GPS near prev_latitude/longitude, else its planned time). Null at the leg's first halt, or
    # when the timetable is not known. prev_is_task: that halt is itself a station of this activity, so the
    # alert waits until the train leaves it.
    prev_station_code: Mapped[str | None] = mapped_column(String(8))
    prev_station_name: Mapped[str | None] = mapped_column(String(120))
    prev_planned_date: Mapped[date | None] = mapped_column(Date)
    prev_planned_arrival: Mapped[time | None] = mapped_column(Time)
    prev_planned_departure: Mapped[time | None] = mapped_column(Time)
    prev_latitude: Mapped[float | None] = mapped_column(Float)
    prev_longitude: Mapped[float | None] = mapped_column(Float)
    prev_is_task: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="0")
    # False once Train Master no longer lists the station (before the journey's first record). Kept, not
    # deleted: a device may have captured against it while offline.
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="1")
    # Added by the crew on the journey (migration 0035), not by Train Master: an extra halt where the work had to
    # be done, e.g. the coaches ran out of water before the next watering station. It is created together with
    # its first record (sync op station_activity.create with `emergency_station`), so the list is already frozen
    # and Train Master never deactivates it.
    is_emergency: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="0")


class StationActivityRecord(Timestamps, Base):
    __tablename__ = "station_activity_records"
    __table_args__ = (
        Index("ix_station_activity_records_journey_activity_station", "journey_id", "activity_type", "station_code"),
        Index("ix_station_activity_records_division_device_ts", "division_id", "device_timestamp"),
        CheckConstraint("latitude IS NULL OR (latitude >= -90 AND latitude <= 90)", name="latitude_range"),
        CheckConstraint("longitude IS NULL OR (longitude >= -180 AND longitude <= 180)", name="longitude_range"),
        # A fix means coordinates; no fix means none.
        CheckConstraint("(location_status = 'ok') = (latitude IS NOT NULL AND longitude IS NOT NULL)",
                        name="location_matches_status"),
    )

    # Device-generated; also the idempotency key of the sync operation that delivers it.
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    division_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("divisions.id"), nullable=False, index=True)
    journey_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("journeys.id"), nullable=False)
    task_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("journey_station_tasks.id"), nullable=False, index=True)
    activity_type: Mapped[ActivityType] = mapped_column(str_enum(ActivityType, 10), nullable=False)
    # The task's station, copied so reports filter and group without a join.
    station_code: Mapped[str] = mapped_column(String(8), nullable=False)
    remarks: Mapped[str | None] = mapped_column(String(REMARKS_MAX))
    # When the photo was taken, by the device clock. server_timestamp is the server's time of receipt; the
    # two together show clock skew.
    device_timestamp: Mapped[datetime] = mapped_column(TZDateTime(), nullable=False)
    server_timestamp: Mapped[datetime] = mapped_column(TZDateTime(), server_default=func.now(), nullable=False)
    latitude: Mapped[float | None] = mapped_column(Numeric(9, 6, asdecimal=False))
    longitude: Mapped[float | None] = mapped_column(Numeric(9, 6, asdecimal=False))
    gps_accuracy_m: Mapped[float | None] = mapped_column(Numeric(8, 2, asdecimal=False))
    gps_timestamp: Mapped[datetime | None] = mapped_column(TZDateTime())
    location_status: Mapped[LocationStatus] = mapped_column(str_enum(LocationStatus, 12), nullable=False)
    # The place name of the fix, looked up on the device when online (migration 0037); coordinates stay the evidence.
    location_name: Mapped[str | None] = mapped_column(String(300))
    # Distance from the station's known coordinates, when both are known (soft geofence; never blocks).
    station_distance_m: Mapped[float | None] = mapped_column(Numeric(10, 1, asdecimal=False))
    # Derived by the server: "location_denied", "location_unavailable", "far_from_station".
    risk_flags: Mapped[list | None] = mapped_column(JSONType)
    device_id: Mapped[str | None] = mapped_column(String(64))
    created_by_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    sync_op_id: Mapped[uuid.UUID | None] = mapped_column()
    payload_hash: Mapped[str] = mapped_column(String(64), nullable=False)

    photos: Mapped[list["StationActivityPhoto"]] = relationship(
        cascade="all, delete-orphan", order_by="StationActivityPhoto.position", lazy="selectin"
    )

    @property
    def photo_media_ids(self) -> list[uuid.UUID]:
        return [p.media_id for p in self.photos]


class StationActivityPhoto(Base):
    __tablename__ = "station_activity_photos"
    __table_args__ = (
        UniqueConstraint("record_id", "position"),
        CheckConstraint(f"position >= 1 AND position <= {MAX_PHOTOS}", name="position_range"),
    )

    record_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("station_activity_records.id", ondelete="CASCADE"),
                                                 primary_key=True)
    media_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("media_objects.id"), primary_key=True, unique=True)
    position: Mapped[int] = mapped_column(Integer, nullable=False)


__all__ = [
    "MAX_PHOTOS",
    "MIN_PHOTOS",
    "REMARKS_MAX",
    "ActivityType",
    "JourneyStationTask",
    "LocationStatus",
    "StationActivityPhoto",
    "StationActivityRecord",
    "TrainActivity",
    "TrainActivityStation",
]
