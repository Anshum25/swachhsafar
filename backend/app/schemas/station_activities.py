"""Station activities: Train Master configuration, the capture sync payload, and what is read back."""

import uuid
from datetime import date, datetime, time

from pydantic import Field, field_validator, model_validator

from app.models.station_activities import MAX_PHOTOS, MIN_PHOTOS, REMARKS_MAX, ActivityType, LocationStatus
from app.schemas.common import Accuracy, AwareDatetime, Latitude, Longitude, ReadModel, StrictModel

# ---- Train Master ------------------------------------------------------------------------------------------


class ActivityConfigIn(StrictModel):
    activity_type: ActivityType
    enabled: bool
    remarks_required: bool = False


class ActivitiesUpdate(StrictModel):
    activities: list[ActivityConfigIn] = Field(min_length=1, max_length=len(ActivityType))

    @field_validator("activities")
    @classmethod
    def _one_each(cls, v: list[ActivityConfigIn]):
        if len({a.activity_type for a in v}) != len(v):
            raise ValueError("each activity may be given once")
        return v


class StationsReplace(StrictModel):
    """The stations the activity applies to. Order does not matter: they are kept in the train's route order."""

    station_codes: list[str] = Field(max_length=200)

    @field_validator("station_codes")
    @classmethod
    def _codes(cls, v: list[str]):
        return [str(c).strip().upper() for c in v]


class ActivityStationOut(ReadModel):
    station_code: str
    station_name: str | None = None
    seq: int
    is_active: bool


class ActivityConfigOut(StrictModel):
    train_id: uuid.UUID
    activity_type: ActivityType
    enabled: bool
    remarks_required: bool
    updated_at: datetime | None = None
    updated_by_id: uuid.UUID | None = None
    stations: list[ActivityStationOut] = []


class RouteStationChoice(StrictModel):
    code: str
    name: str | None = None
    selected: bool


class ActivityStationsOut(StrictModel):
    train_id: uuid.UUID
    activity_type: ActivityType
    stations: list[ActivityStationOut]
    # Every station of the train's route, marked where selected: what the Train Master screen picks from.
    route: list[RouteStationChoice]


# ---- capture (sync op "station_activity.create") -----------------------------------------------------------


class EmergencyStationIn(StrictModel):
    """A halt of the journey's route the crew adds to the activity's list (task_id is then the new task's id)."""

    station_code: str = Field(min_length=1, max_length=8)
    direction: int = Field(ge=1, le=2)

    @field_validator("station_code")
    @classmethod
    def _code(cls, v: str):
        return v.strip().upper()


class StationActivityIn(StrictModel):
    """Server-owned fields (created_by_id, division_id, server_timestamp, risk_flags) are not accepted: the
    model rejects unknown fields, and the server sets them."""

    id: uuid.UUID = Field(description="Device-generated; the idempotency key")
    journey_id: uuid.UUID
    task_id: uuid.UUID
    activity_type: ActivityType
    remarks: str | None = Field(default=None, max_length=REMARKS_MAX)
    device_timestamp: AwareDatetime
    latitude: Latitude | None = None
    longitude: Longitude | None = None
    gps_accuracy_m: Accuracy | None = None
    gps_timestamp: AwareDatetime | None = None
    location_status: LocationStatus
    # The place name of the fix, looked up on the device when online (as for attendance); never evidence.
    location_name: str | None = Field(default=None, max_length=300)
    photo_media_ids: list[uuid.UUID] = Field(min_length=MIN_PHOTOS, max_length=MAX_PHOTOS)
    # Sent when task_id is a station the crew added on the journey (an emergency station) and the device has not
    # yet seen it on the server: the server creates the task with this id, or uses it if it already exists.
    emergency_station: EmergencyStationIn | None = None

    @field_validator("remarks")
    @classmethod
    def _blank_is_none(cls, v: str | None):
        return v or None

    @field_validator("photo_media_ids")
    @classmethod
    def _distinct(cls, v: list[uuid.UUID]):
        if len(set(v)) != len(v):
            raise ValueError("photos must be distinct")
        return v

    @model_validator(mode="after")
    def _location(self):
        has_fix = self.latitude is not None and self.longitude is not None
        if (self.location_status == LocationStatus.OK) != has_fix:
            raise ValueError("latitude and longitude are given exactly when location_status is 'ok'")
        if not has_fix and (self.latitude is not None or self.longitude is not None or self.gps_accuracy_m is not None):
            raise ValueError("no coordinates without a location fix")
        return self


# ---- read side ---------------------------------------------------------------------------------------------


class StationActivityRecordOut(ReadModel):
    id: uuid.UUID
    division_id: uuid.UUID
    journey_id: uuid.UUID
    task_id: uuid.UUID
    activity_type: ActivityType
    station_code: str
    remarks: str | None
    device_timestamp: datetime
    server_timestamp: datetime
    latitude: float | None
    longitude: float | None
    gps_accuracy_m: float | None
    gps_timestamp: datetime | None
    location_status: LocationStatus
    location_name: str | None = None
    station_distance_m: float | None
    risk_flags: list[str] | None
    created_by_id: uuid.UUID
    created_by_name: str | None = None
    photo_media_ids: list[uuid.UUID]
    updated_at: datetime


class JourneyStationTaskOut(ReadModel):
    id: uuid.UUID
    journey_id: uuid.UUID
    activity_type: ActivityType
    direction: int
    train_id: uuid.UUID | None
    train_no: str
    station_code: str
    station_name: str | None
    seq: int
    planned_date: date | None
    planned_arrival: time | None
    planned_departure: time | None
    is_active: bool
    is_emergency: bool = False
    updated_at: datetime
    # The halt before this station, where the crew's phones alert (null at a leg's first halt).
    prev_station_code: str | None = None
    prev_station_name: str | None = None
    prev_planned_date: date | None = None
    prev_planned_arrival: time | None = None
    prev_planned_departure: time | None = None
    prev_latitude: float | None = None
    prev_longitude: float | None = None
    prev_is_task: bool = False


class JourneyTaskStatusOut(JourneyStationTaskOut):
    status: str  # done | pending
    records: list[StationActivityRecordOut] = []


class RouteHalt(StrictModel):
    code: str
    name: str | None = None


class JourneyActivityOut(StrictModel):
    journey_id: uuid.UUID
    activity_type: ActivityType
    remarks_required: dict[int, bool]  # per direction, from that direction's train
    done: int
    total: int
    tasks: list[JourneyTaskStatusOut]
    # Per direction, the halts of that leg in running order: what an emergency station is chosen from.
    route: dict[int, list[RouteHalt]] = {}


class StationActivityReportPhoto(StrictModel):
    media_id: uuid.UUID
    at: datetime  # when its record was captured on the device


class StationActivityReportRow(StrictModel):
    task_id: uuid.UUID
    journey_id: uuid.UUID
    division_id: uuid.UUID
    journey_date: date
    train_no: str
    direction: int
    station_code: str
    station_name: str | None
    seq: int
    planned_date: date | None
    is_active: bool
    is_emergency: bool = False
    status: str  # done | pending
    record_count: int
    photo_count: int
    # Every photo of the station's records, in capture order: what the report shows.
    photos: list[StationActivityReportPhoto] = []
    captured_by: list[str]
    first_captured_at: datetime | None
    last_captured_at: datetime | None
    last_received_at: datetime | None
    # Some record of this station was saved without a location fix, or the server flagged where it was taken.
    location_flagged: bool
    location_statuses: list[LocationStatus]
    # Some record was taken farther from the station than STATION_GEOFENCE_M allows (only when it is set).
    far_from_station: bool = False
