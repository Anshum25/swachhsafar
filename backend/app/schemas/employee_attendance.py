import uuid
from datetime import date, datetime
from typing import Literal

from pydantic import AwareDatetime, Field

from app.models.employee_attendance import DEFAULT_RADIUS_M, MAX_RADIUS_M, MIN_RADIUS_M
from app.schemas.common import Accuracy, Captured, Latitude, LocationName, Longitude, ReadModel, StrictModel
from app.schemas.security import CaptureSecurity


class LocationIn(StrictModel):
    division_id: uuid.UUID
    name: str = Field(min_length=1, max_length=100)
    address: str | None = Field(default=None, max_length=300)
    latitude: Latitude
    longitude: Longitude
    radius_m: int = Field(default=DEFAULT_RADIUS_M, ge=MIN_RADIUS_M, le=MAX_RADIUS_M)


class LocationUpdate(StrictModel):
    name: str | None = Field(default=None, min_length=1, max_length=100)
    address: str | None = Field(default=None, max_length=300)
    latitude: Latitude | None = None
    longitude: Longitude | None = None
    radius_m: int | None = Field(default=None, ge=MIN_RADIUS_M, le=MAX_RADIUS_M)
    active: bool | None = None


class EmployeesReplace(StrictModel):
    user_ids: list[uuid.UUID] = Field(default_factory=list, max_length=1000)


class LocationEmployee(ReadModel):
    id: uuid.UUID
    name: str
    emp_id: str


class LocationOut(ReadModel):
    id: uuid.UUID
    division_id: uuid.UUID
    name: str
    address: str | None
    latitude: float
    longitude: float
    radius_m: int
    active: bool
    employees: list[LocationEmployee] = []


class CheckIn(Captured):
    """Check-in or check-out: a selfie and where the device was. The server works out the distance."""

    id: uuid.UUID = Field(description="Device-generated UUID of the day's record; idempotency key of the check-in")
    location_id: uuid.UUID | None = Field(default=None, description="Where the employee checks in (one of theirs). "
                                          "Omitted: the nearest of theirs not yet visited today. Ignored on check-out.")
    gps_accuracy_m: Accuracy | None = None
    gps_timestamp: AwareDatetime | None = None
    location_name: LocationName | None = None
    photo_media_id: uuid.UUID
    security: CaptureSecurity | None = None


class CheckOut(CheckIn):
    id: uuid.UUID = Field(description="The day's record (the check-in's id)")


Status = Literal["checked_in", "done", "missed_check_out"]


class RecordOut(ReadModel):
    id: uuid.UUID
    division_id: uuid.UUID
    user_id: uuid.UUID
    user_name: str
    emp_id: str
    location_id: uuid.UUID
    location_name: str
    work_date: date
    status: Status
    check_in_at: datetime
    check_in_distance_m: float
    check_in_location_name: str | None
    check_in_photo_media_id: uuid.UUID
    check_in_flags: list[str] | None
    check_out_at: datetime | None
    check_out_distance_m: float | None
    check_out_location_name: str | None
    check_out_photo_media_id: uuid.UUID | None
    check_out_flags: list[str] | None
    minutes: int | None = Field(description="Check-out minus check-in, whole minutes; null until checked out")
    day_minutes: int | None = Field(default=None, description="The employee's minutes that day at every location, "
                                    "checked-out visits only; null until one is checked out")


class MyDay(ReadModel):
    """What the Employee attendance card shows: the date, where the employee may check in, and the day's record."""

    today: date
    server_time: datetime
    locations: list[LocationOut]
    open: RecordOut | None = Field(description="A check-in waiting for its check-out")
    today_record: RecordOut | None = Field(description="Today's latest record, open or done")
    visits: list[RecordOut] = Field(default_factory=list, description="Today's records, one per location visited, oldest first")
    can_check_in: bool = Field(description="Nothing open, and a location of theirs not yet visited today")
