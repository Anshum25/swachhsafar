"""A train whose route and timetable are entered by hand rather than read from RailRadar.

For routes RailRadar does not know -- a metro line used to test station-wise attendance, a private service --
a JSON file lists the stations in running order, each with its position and its time after departure:

    {"train_no": "90001", "name": "...", "coaches": ["C1", "C2"],
     "stations": [{"code": "AMTHJ", "name": "Thaltej", "lat": 23.04975, "lon": 72.51599, "minutes": 0}, ...]}

The train then behaves like any Train Master train: its route offers the stations to take attendance at, the
timetable gives each attendance its closing time (and so its "missed" lock), and each station's own position
builds the route window the GPS check uses (services/route_window). It is marked schedule_status "manual", so
the timetable sync and the refresh buttons never replace it with what RailRadar says (it says nothing).

A route may name its return train ("return": {"train_no": "90002", "name": "..."}): the same stations run the
other way, with the same gaps between them, loaded as a train of its own and linked as the outbound train's
return train -- the timetable's Direction 2, and the leg a journey comes back on. Attendance stations are
chosen for it separately, like for any train.

Loaded with `python -m app.cli load-route` (app/cli.py). Loading again updates the same train: route,
timetable and times change; coaches and the attendance stations chosen in Master data are kept when they still
fit the route.
"""
import json
import math
from datetime import datetime, time, timedelta
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.errors import BusinessRuleViolation
from app.models import CoachClass, Division, Train, TrainCoach, TrainStop
from app.services.common import audit
from app.services.trains import is_configured, refresh_journey_plans
from app.timeutil import utcnow

ROUTES_DIR = Path(__file__).resolve().parents[1] / "data" / "manual_routes"
MANUAL = "manual"


def bundled_routes() -> dict[str, Path]:
    """Route files shipped with the app, by file name without .json."""
    return {p.stem: p for p in sorted(ROUTES_DIR.glob("*.json"))}


def read_route(path: Path) -> dict:
    spec = json.loads(Path(path).read_text(encoding="utf-8"))
    stations = spec.get("stations") or []
    if not spec.get("train_no") or not spec.get("name") or len(stations) < 2:
        raise BusinessRuleViolation("A route needs train_no, name and at least two stations", code="invalid_route")
    codes = [str(s.get("code", "")).strip().upper() for s in stations]
    if any(not c or len(c) > 8 for c in codes) or len(set(codes)) != len(codes):
        raise BusinessRuleViolation("Each station needs its own code of 1-8 characters", code="invalid_route")
    minutes = [int(s.get("minutes", -1)) for s in stations]
    if minutes[0] != 0 or any(b <= a for a, b in zip(minutes, minutes[1:])):
        raise BusinessRuleViolation("Station minutes must start at 0 and rise along the route", code="invalid_route")
    for s in stations:
        lat, lon = float(s["lat"]), float(s["lon"])
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            raise BusinessRuleViolation(f"Station {s['code']} has an impossible position", code="invalid_route")
    return spec


def reversed_route(spec: dict) -> dict:
    """The return train of `spec`: its stations the other way round, the same minutes between each."""
    back = spec["return"]
    stations = list(reversed(spec["stations"]))
    total = int(stations[0]["minutes"])
    return dict(train_no=str(back["train_no"]), name=back["name"], coaches=back.get("coaches") or spec.get("coaches"),
                stations=[{**st, "minutes": total - int(st["minutes"])} for st in stations])


def _km(a: dict, b: dict) -> float:
    rad = math.pi / 180
    dp, dl = (b["lat"] - a["lat"]) * rad, (b["lon"] - a["lon"]) * rad
    h = math.sin(dp / 2) ** 2 + math.cos(a["lat"] * rad) * math.cos(b["lat"] * rad) * math.sin(dl / 2) ** 2
    return 2 * 6371.0 * math.asin(min(1.0, math.sqrt(h)))


def load_route(db: Session, division: Division, spec: dict, start: time, *, dwell_minutes: int = 1,
               return_start: time | None = None) -> tuple[Train, bool]:
    """Creates or updates the division's train for `spec`, departing its first station at `start` (India time).
    With a "return" in the spec, its return train is loaded too, leaving at `return_start` (by default 15 minutes
    after the outbound arrives), and linked as train.return_train. Returns (train, created). Flushes; the
    caller commits."""
    stations = [{**s, "code": str(s["code"]).strip().upper(), "lat": float(s["lat"]), "lon": float(s["lon"])}
                for s in spec["stations"]]
    train = db.scalar(select(Train).options(selectinload(Train.stops), selectinload(Train.coaches))
                      .where(Train.division_id == division.id, Train.train_no == spec["train_no"]))
    if train is not None and train.deleted_at is not None:  # entered again after being deleted: it comes back
        train.deleted_at, train.is_active = None, True
    created = train is None
    if created:
        train = Train(division_id=division.id, train_no=spec["train_no"], name=spec["name"][:100], duration_days=1,
                      operational_days=1, daywise=False, inspection_rounds_per_day=1, before_inspection_enabled=True,
                      after_inspection_enabled=True, is_active=True)
        db.add(train)
        for i, code in enumerate(spec.get("coaches") or ["C1"], 1):
            train.coaches.append(TrainCoach(code=code.upper(), classification=CoachClass.AC, position=i))

    base = datetime.combine(datetime(2000, 1, 1).date(), start)

    def at(minutes: int) -> tuple[time, int]:
        moment = base + timedelta(minutes=minutes)
        return moment.time(), 1 + (moment.date() - base.date()).days

    train.name = spec["name"][:100]
    train.route_stations = [dict(code=s["code"], name=s["name"], lat=s["lat"], lon=s["lon"]) for s in stations]
    train.stops.clear()
    db.flush()
    along = 0.0
    last = len(stations) - 1
    for i, s in enumerate(stations):
        if i:
            along += _km(stations[i - 1], s)
        arrival, arrival_day = at(s["minutes"]) if i else (None, None)
        departure, departure_day = at(s["minutes"] + (dwell_minutes if i else 0)) if i < last else (None, None)
        train.stops.append(TrainStop(seq=i + 1, station_code=s["code"], station_name=s["name"][:120],
                                     arrival=arrival, departure=departure, arrival_day=arrival_day,
                                     departure_day=departure_day, distance_km=round(along, 1)))
    end_time, end_day = at(stations[-1]["minutes"])
    train.origin_code, train.destination_code = stations[0]["code"], stations[-1]["code"]
    train.destination_name = stations[-1]["name"][:120]
    train.start_time, train.end_time = start, end_time
    train.arrival_days = end_day - 1
    train.run_days = None                       # every day
    train.distance_km = round(along, 1)
    train.duration_minutes = stations[-1]["minutes"]
    train.schedule_status = MANUAL
    train.schedule_synced_at = train.schedule_checked_at = utcnow()
    train.schedule_error, train.schedule_failures, train.schedule_hash = None, 0, None
    # Attendance stations chosen in Master data stay, when they are all still on the route.
    route_codes = {s["code"] for s in stations}
    if train.attendance_station_codes and not set(train.attendance_station_codes) <= route_codes:
        train.attendance_station_codes = None
        train.attendance_station_count = None
        train.attendance_valid_until = None
    db.flush()
    if is_configured(train):
        refresh_journey_plans(db, train)
    audit(db, actor_id=None, action="train.route.manual", entity=train, division_id=division.id,
          changes={"stations": [s["code"] for s in stations], "start": start.strftime("%H:%M")})
    if spec.get("return"):
        if return_start is None:
            return_start = (datetime.combine(base.date(), end_time) + timedelta(minutes=15)).time()
        back, _ = load_route(db, division, reversed_route(spec), return_start, dwell_minutes=dwell_minutes)
        train.return_train = back
        db.flush()
    return train, created
