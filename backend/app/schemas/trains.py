import uuid
from datetime import datetime, time
from typing import Literal

from pydantic import Field, field_validator, model_validator

from app.models import CoachClass
from app.models.trains import MAX_ATTENDANCE_STATIONS
from app.schemas.common import CoachCode, ReadModel, StrictModel

FeedbackDays = Literal["all", "running"]
MAX_STAGE_NAME = 60


class RouteStationOut(StrictModel):
    code: str
    name: str
    # Whether the station's location is known (app/data/station_locations.json); attendance windows are
    # checked from the nearest located station when it is not.
    located: bool | None = None
    # The station's own position, on a route entered by hand (services/manual_route).
    lat: float | None = None
    lon: float | None = None


class RouteWindowOut(StrictModel):
    """The stretch of route an attendance may be taken on (services/route_window.build_window)."""
    path: list[list[float]]   # [[latitude, longitude, km from the first point], ...]
    from_code: str
    to_code: str


class AttendanceStageOut(StrictModel):
    """One attendance stage of a journey (services/trains.attendance_plan)."""
    stage: int
    kind: str          # source | station | end; legacy stages: source | enroute | destination | end
    label: str
    station_code: str | None = None
    station_name: str | None = None
    # Station stages only: the last station of the route at which this attendance can still be taken.
    valid_until_code: str | None = None
    valid_until_name: str | None = None
    window: RouteWindowOut | None = None
    # When the train is timetabled to leave valid_until_code: "HH:MM" and the day it falls on, counted from
    # the day the train leaves its first station (1). Past this (plus the division's grace) the stage is
    # missed. None when the train's timetable had not been read, and on every legacy stage.
    closes_time: str | None = None
    closes_day: int | None = None
    # 1 = going out with the journey's train, 2 = coming back with its return train. Absent on journeys planned
    # before the round trip was planned (all going).
    leg: int | None = None
    # Going stages of a round trip: when the return train leaves ("HH:MM" and the journey day, counted as
    # closes_day). From then on a going stage still not taken is missed -- the train is on its way back.
    leg_ends_time: str | None = None
    leg_ends_day: int | None = None


class CoachIn(StrictModel):
    code: CoachCode
    classification: CoachClass


class CoachOut(ReadModel):
    code: str
    classification: CoachClass
    position: int


def one_way_days(operational_days: int) -> int:
    """Operational days cover the going and the return leg, so one leg (duration_days, the gap to the
    return train) is half of them, rounded up: 1 or 2 days -> 1, 3 or 4 -> 2."""
    return min(max((operational_days + 1) // 2, 1), 15)


class _TrainFields(StrictModel):
    name: str = Field(min_length=2, max_length=100)
    # Derived from operational_days when not sent (the Train Master form no longer asks for it).
    duration_days: int | None = Field(default=None, ge=0, le=15)
    operational_days: int = Field(ge=1, le=30)
    start_time: time | None = None
    end_time: time | None = None
    return_start_time: time | None = None
    return_end_time: time | None = None
    daywise: bool = False
    # The originating train is called Down (its return Up); False: Up (Train.outbound_down).
    outbound_down: bool = True
    inspection_rounds_per_day: int = Field(default=1, ge=1, le=100)
    inspection_columns: int | None = Field(default=None, ge=1, le=20)
    before_inspection_enabled: bool = False
    after_inspection_enabled: bool = True
    # ---- passenger feedback configuration (services/feedback_plan) ----
    feedback_enabled: bool = True
    feedback_daily_target: int | None = Field(default=None, ge=1, le=500,
                                              description="Passenger feedback required per journey day, whole train")
    feedback_coach_daily_target: int | None = Field(default=None, ge=1, le=100,
                                                    description="Optional target per coach per journey day")
    feedback_min_daily: int | None = Field(default=None, ge=1, le=500, description="Optional daily floor")
    feedback_from_day: int = Field(default=1, ge=1, le=30)
    feedback_to_day: int | None = Field(default=None, ge=1, le=30)
    feedback_days: FeedbackDays = "all"
    feedback_targets_active: bool = True
    feedback_round_target: int | None = Field(default=None, ge=1, le=100,
                                              description="Passenger feedbacks needed in each coach in each round")
    feedback_rounds: int | None = Field(default=None, ge=1, le=30, description="Rounds of feedback in a journey")
    railway_feedback_target: int | None = Field(default=None, ge=1, le=100,
                                                description="Railway official feedbacks needed in each direction")


def _unique_codes(coaches: list[CoachIn]) -> list[CoachIn]:
    codes = [c.code for c in coaches]
    if len(codes) != len(set(codes)):
        raise ValueError("coach codes must be unique")
    return coaches


class TrainCreate(_TrainFields):
    division_id: uuid.UUID
    train_no: str = Field(min_length=3, max_length=15, pattern=r"^[0-9A-Z]+( / [0-9A-Z]+)?$")
    coaches: list[CoachIn] = Field(min_length=1, max_length=40)

    _codes = field_validator("coaches")(_unique_codes)

    @model_validator(mode="after")
    def _phase(self):
        if not (self.before_inspection_enabled or self.after_inspection_enabled):
            raise ValueError("at least one inspection phase must be enabled")
        if self.duration_days is None:
            self.duration_days = one_way_days(self.operational_days)
        return self


class TrainUpdate(StrictModel):
    name: str | None = Field(default=None, min_length=2, max_length=100)
    duration_days: int | None = Field(default=None, ge=0, le=15)
    operational_days: int | None = Field(default=None, ge=1, le=30)
    start_time: time | None = None
    end_time: time | None = None
    return_start_time: time | None = None
    return_end_time: time | None = None
    daywise: bool | None = None
    outbound_down: bool | None = None
    inspection_rounds_per_day: int | None = Field(default=None, ge=1, le=100)
    inspection_columns: int | None = Field(default=None, ge=1, le=20)
    before_inspection_enabled: bool | None = None
    after_inspection_enabled: bool | None = None
    is_active: bool | None = None
    feedback_enabled: bool | None = None
    # Explicit null clears a target (no target); leaving the field out keeps it.
    feedback_daily_target: int | None = Field(default=None, ge=1, le=500)
    feedback_coach_daily_target: int | None = Field(default=None, ge=1, le=100)
    feedback_min_daily: int | None = Field(default=None, ge=1, le=500)
    feedback_from_day: int | None = Field(default=None, ge=1, le=30)
    feedback_to_day: int | None = Field(default=None, ge=1, le=30)
    feedback_days: FeedbackDays | None = None
    feedback_targets_active: bool | None = None
    feedback_round_target: int | None = Field(default=None, ge=1, le=100)
    feedback_rounds: int | None = Field(default=None, ge=1, le=30)
    railway_feedback_target: int | None = Field(default=None, ge=1, le=100)

    @model_validator(mode="after")
    def _not_null(self):
        for k in ("feedback_enabled", "feedback_from_day", "feedback_days", "feedback_targets_active", "outbound_down"):
            if k in self.model_fields_set and getattr(self, k) is None:
                raise ValueError(f"{k} cannot be null")
        return self

    # Station-wise attendance. Both null clears it (journeys go back to the five standard stages); otherwise
    # exactly `attendance_station_count` distinct stations of the train's route (first and last included).
    attendance_station_count: int | None = Field(default=None, ge=1, le=MAX_ATTENDANCE_STATIONS)
    attendance_station_codes: list[str] | None = Field(default=None, max_length=MAX_ATTENDANCE_STATIONS)
    # {opening station code: last station code it stays open at}; stations left out use the default window.
    attendance_valid_until: dict[str, str] | None = Field(default=None, max_length=MAX_ATTENDANCE_STATIONS)
    # Stations of the return train's route, for the way back. Counted in attendance_station_count with the
    # outbound ones; a station may be in both lists (Ahmedabad going out and coming back).
    attendance_return_station_codes: list[str] | None = Field(default=None, max_length=MAX_ATTENDANCE_STATIONS)
    # The way back's windows: {return station code: last station code on the return train's route}.
    attendance_return_valid_until: dict[str, str] | None = Field(default=None, max_length=MAX_ATTENDANCE_STATIONS)
    # A count without stations: each attendance's name, in stage order (the up ones, then the down ones); as
    # many as attendance_station_count. An empty entry keeps the default name; null gives every one its default.
    attendance_stage_names: list[str | None] | None = Field(default=None, max_length=MAX_ATTENDANCE_STATIONS)

    @field_validator("attendance_stage_names")
    @classmethod
    def _names(cls, v):
        if v is None:
            return None
        v = [(str(n).strip() or None) if n is not None else None for n in v]
        if any(n is not None and len(n) > MAX_STAGE_NAME for n in v):
            raise ValueError(f"an attendance name can be at most {MAX_STAGE_NAME} characters")
        return v

    @field_validator("attendance_valid_until", "attendance_return_valid_until")
    @classmethod
    def _upper_codes(cls, v):
        return None if v is None else {str(k).strip().upper(): str(c).strip().upper() for k, c in v.items()}

    @field_validator("attendance_station_codes", "attendance_return_station_codes")
    @classmethod
    def _distinct_stations(cls, v):
        if v is not None:
            v = [str(c).strip().upper() for c in v]
            if len(v) != len(set(v)):
                raise ValueError("a station can be selected only once")
        return v


class CoachesReplace(StrictModel):
    coaches: list[CoachIn] = Field(min_length=1, max_length=40)

    _codes = field_validator("coaches")(_unique_codes)


class TrainOut(ReadModel):
    id: uuid.UUID
    division_id: uuid.UUID
    train_no: str
    name: str
    duration_days: int
    operational_days: int
    start_time: time | None
    end_time: time | None
    return_start_time: time | None
    return_end_time: time | None
    daywise: bool
    outbound_down: bool = True
    inspection_rounds_per_day: int
    inspection_columns: int | None = None
    before_inspection_enabled: bool
    after_inspection_enabled: bool
    is_active: bool
    # Set once the train is deleted from the Train Master (migration 0061). Devices syncing by updated_at hear of it
    # this way and hide it; GET /trains no longer lists it.
    deleted_at: datetime | None = None
    coaches: list[CoachOut]
    route_stations: list[RouteStationOut] | None = None
    attendance_station_count: int | None = None
    attendance_station_codes: list[str] | None = None
    attendance_valid_until: dict[str, str] | None = None
    attendance_return_station_codes: list[str] | None = None
    attendance_return_valid_until: dict[str, str] | None = None
    attendance_stage_names: list[str | None] | None = None
    # The return train's route (Train.return_train), to choose the stations of the way back from.
    return_route_stations: list[RouteStationOut] | None = None
    updated_at: datetime

    @field_validator("route_stations", "return_route_stations", mode="before")
    @classmethod
    def _located(cls, v):
        from app.services.route_window import location_of
        if not isinstance(v, list):
            return v
        return [dict(r, located=r.get("lat") is not None or location_of(r.get("code")) is not None)
                if isinstance(r, dict) else r for r in v]
    # ---- route and timetable (RailRadar) ----
    origin_code: str | None = None
    origin_name: str | None = None
    destination_code: str | None = None
    destination_name: str | None = None
    run_days: str | None = None
    arrival_days: int | None = None
    return_train_id: uuid.UUID | None = None
    return_train_no: str | None = None
    distance_km: float | None = None
    duration_minutes: int | None = None
    schedule_status: str | None = None
    schedule_synced_at: datetime | None = None
    schedule_checked_at: datetime | None = None
    schedule_error: str | None = None
    auto_journeys: bool = False
    # ---- passenger feedback configuration ----
    feedback_enabled: bool = True
    feedback_daily_target: int | None = None
    feedback_coach_daily_target: int | None = None
    feedback_min_daily: int | None = None
    feedback_from_day: int = 1
    feedback_to_day: int | None = None
    feedback_days: str = "all"
    feedback_targets_active: bool = True
    feedback_round_target: int | None = None
    feedback_rounds: int | None = None
    railway_feedback_target: int | None = None


class StopOut(ReadModel):
    seq: int
    code: str
    name: str | None
    arrival: str | None
    arrival_day: int | None
    departure: str | None
    departure_day: int | None
    day: int
    halt_minutes: int | None
    distance_km: float | None
    platform: str | None


class DirectionOut(ReadModel):
    direction: int
    train_id: uuid.UUID
    train_no: str
    train_name: str
    origin_code: str | None
    origin_name: str | None
    destination_code: str | None
    destination_name: str | None
    departure: str | None
    arrival: str | None
    arrival_days: int | None
    journey_days: int | None
    run_days: list[str] | None
    distance_km: float | None
    duration_minutes: int | None
    schedule_status: str | None
    schedule_synced_at: datetime | None
    schedule_checked_at: datetime | None
    schedule_error: str | None
    stops: list[StopOut]


class SyncRunOut(ReadModel):
    id: uuid.UUID
    train_id: uuid.UUID
    train_no: str
    trigger: str
    started_at: datetime
    finished_at: datetime
    outcome: str
    error_kind: str | None
    message: str | None
    changes: dict | None


class TimetableOut(ReadModel):
    train_id: uuid.UUID
    train_no: str
    outbound: DirectionOut | None
    inbound: DirectionOut | None
    runs: list[SyncRunOut]
    bulk_running: bool


class RefreshOut(ReadModel):
    outcome: str
    message: str | None
    changed: int
    journeys_updated: int
    timetable: TimetableOut


class BulkRefreshIn(StrictModel):
    division_id: uuid.UUID | None = None
    only_due: bool = Field(default=False, description="Only trains never read, stale, or failed and due for a retry")


class BulkRefreshOut(ReadModel):
    accepted: bool
    trains: int
    message: str
