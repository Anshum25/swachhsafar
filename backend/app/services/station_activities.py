"""Station activities: garbage collection and carriage watering (models in app/models/station_activities.py).

Train Master says, per train and activity, whether it is on and at which route stations. A journey gets its own
task list per activity from BOTH its trains (direction 1 = its train, 2 = the linked return train). The list
follows Train Master until the journey's first record for that activity and is then left as it is
(`refresh`). A station dropped from Train Master is deactivated, never deleted, so a record captured offline
against it still has its task; such a record is accepted.

Captures arrive through POST /sync/batch as "station_activity.create" (`create`), saved on the device first.
A task is done when a record exists for it; that is counted, never stored, so nothing a device sends can
change a task's status.

Emergency stations: the crew may add any halt of the journey's route to an activity's list (the water ran out
before the next watering station). The device sends the new task's id with the first record, plus
`emergency_station` {station_code, direction}; the server creates the task (`is_emergency`) in the same
transaction as the record (`_emergency_task`). The list is then frozen, so Train Master never touches it.
"""

import uuid
from datetime import date, datetime, time

from sqlalchemy import exists, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.config import get_settings
from app.errors import BusinessRuleViolation, Conflict, Forbidden, NotFound
from app.models import (
    ActivityType,
    Journey,
    JourneyStationTask,
    JourneyStatus,
    LocationStatus,
    MediaKind,
    StaffAllocation,
    StationActivityPhoto,
    StationActivityRecord,
    Train,
    TrainActivity,
    TrainActivityStation,
    User,
)
from app.schemas.common import PageParams
from app.schemas.station_activities import ActivitiesUpdate, StationActivityIn, StationsReplace
from app.security.principal import Principal
from app.services import media
from app.services.common import audit, check_replay, payload_hash
from app.services.journeys import check_capture_window, is_allocated
from app.services.policy import get_policy
from app.services.route_window import _km, location_of
from app.timeutil import today_ist

OP_TYPE = "station_activity.create"
PHOTO_KIND = {ActivityType.GARBAGE: MediaKind.GARBAGE_PHOTO, ActivityType.WATERING: MediaKind.WATERING_PHOTO}
DONE, PENDING = "done", "pending"


def perm(activity: ActivityType, verb: str) -> str:
    """garbage.submit, watering.config.manage ... -- the activity is its own module and permission prefix."""
    return f"{ActivityType(activity).value}.{verb}"


def route_of(train: Train | None) -> list[dict]:
    """The train's stations in running order, [{code, name}]: the route read from RailRadar, else its timetable."""
    if train is None:
        return []
    route = [dict(code=r["code"], name=r.get("name")) for r in (train.route_stations or []) if isinstance(r, dict) and r.get("code")]
    if not route:
        route = [dict(code=s.station_code, name=s.station_name) for s in train.stops]
    seen, out = set(), []
    for r in route:  # a station the route passes twice is selectable once, at its first halt
        if r["code"] not in seen:
            seen.add(r["code"])
            out.append(r)
    return out


# ---- Train Master ------------------------------------------------------------------------------------------


def _train(db: Session, p: Principal, train_id: uuid.UUID) -> Train:
    train = db.get(Train, train_id)
    if train is None or not p.can_access_division(train.division_id):
        raise NotFound("Train not found")
    return train


def _require_view(p: Principal, activity: ActivityType, division_id: uuid.UUID) -> None:
    """Reading a configuration: the activity's read or config right. Raises what require() would for read."""
    if not (p.has(perm(activity, "read"), division_id) or p.has(perm(activity, "config.manage"), division_id)):
        p.require(perm(activity, "read"), division_id)


def _configs(db: Session, train_id: uuid.UUID) -> dict[ActivityType, TrainActivity]:
    return {c.activity_type: c for c in db.scalars(select(TrainActivity).where(TrainActivity.train_id == train_id))}


def _stations(db: Session, train_id: uuid.UUID, activity: ActivityType, *, active_only: bool = False) -> list[TrainActivityStation]:
    stmt = select(TrainActivityStation).where(TrainActivityStation.train_id == train_id,
                                              TrainActivityStation.activity_type == activity)
    if active_only:
        stmt = stmt.where(TrainActivityStation.is_active.is_(True))
    return list(db.scalars(stmt.order_by(TrainActivityStation.seq, TrainActivityStation.station_code)))


def _station_out(train: Train, rows: list[TrainActivityStation]) -> list[dict]:
    names = {r["code"]: r["name"] for r in route_of(train)}
    return [dict(station_code=s.station_code, station_name=names.get(s.station_code), seq=s.seq, is_active=s.is_active)
            for s in rows if s.is_active]


def _config_out(db: Session, train: Train, activity: ActivityType, cfg: TrainActivity | None) -> dict:
    return dict(train_id=train.id, activity_type=activity, enabled=bool(cfg and cfg.enabled),
                remarks_required=bool(cfg and cfg.remarks_required), updated_at=cfg.updated_at if cfg else None,
                updated_by_id=cfg.updated_by_id if cfg else None,
                stations=_station_out(train, _stations(db, train.id, activity, active_only=True)))


def get_config(db: Session, p: Principal, train_id: uuid.UUID) -> list[dict]:
    """Both activities' configuration for a train; only those the caller may see (its office subscribes to)."""
    train = _train(db, p, train_id)
    shown = [a for a in ActivityType
             if p.has(perm(a, "read"), train.division_id) or p.has(perm(a, "config.manage"), train.division_id)]
    if not shown:
        _require_view(p, ActivityType.GARBAGE, train.division_id)  # raises module_disabled / permission_denied
    configs = _configs(db, train.id)
    return [_config_out(db, train, a, configs.get(a)) for a in shown]


def update_config(db: Session, p: Principal, train_id: uuid.UUID, body: ActivitiesUpdate) -> list[dict]:
    train = _train(db, p, train_id)
    for item in body.activities:  # all rights first: nothing is written unless every change is allowed
        p.require(perm(item.activity_type, "config.manage"), train.division_id)
    configs = _configs(db, train.id)
    for item in body.activities:
        cfg = configs.get(item.activity_type)
        before = dict(enabled=cfg.enabled, remarks_required=cfg.remarks_required) if cfg else dict(enabled=False, remarks_required=False)
        after = dict(enabled=item.enabled, remarks_required=item.remarks_required)
        if cfg is not None and before == after:
            continue  # unchanged: no write, no audit entry
        if cfg is None:
            cfg = TrainActivity(train_id=train.id, activity_type=item.activity_type)
            db.add(cfg)
        cfg.enabled, cfg.remarks_required, cfg.updated_by_id = item.enabled, item.remarks_required, p.id
        db.flush()
        audit(db, actor_id=p.id, action=f"train.activity.{item.activity_type.value}.update", entity=cfg,
              division_id=train.division_id,
              changes={"train_id": str(train.id), **{k: {"from": before[k], "to": after[k]} for k in after}})
    db.flush()
    refresh_for_trains(db, [train.id])
    db.commit()
    return [_config_out(db, train, item.activity_type, _configs(db, train.id).get(item.activity_type)) for item in body.activities]


def get_stations(db: Session, p: Principal, train_id: uuid.UUID, activity: ActivityType) -> dict:
    train = _train(db, p, train_id)
    _require_view(p, activity, train.division_id)
    return _stations_out(db, train, activity)


def _stations_out(db: Session, train: Train, activity: ActivityType) -> dict:
    active = _station_out(train, _stations(db, train.id, activity, active_only=True))
    chosen = {s["station_code"] for s in active}
    return dict(train_id=train.id, activity_type=activity, stations=active,
                route=[dict(code=r["code"], name=r["name"], selected=r["code"] in chosen) for r in route_of(train)])


def check_stations(train: Train, codes: list[str]) -> list[str]:
    """The chosen stations, validated and in route order (as trains.check_attendance_config)."""
    allowed = [r["code"] for r in route_of(train)]
    if not allowed:
        raise BusinessRuleViolation("This train's route is not known yet; load its route before choosing stations",
                                    code="route_unknown")
    if len(codes) != len(set(codes)):
        raise BusinessRuleViolation("A station can be selected only once", code="duplicate_station")
    outside = [c for c in codes if c not in allowed]
    if outside:
        raise BusinessRuleViolation("Selected stations must be on this train's route", code="station_not_on_route",
                                    details={"stations": outside})
    return sorted(codes, key=allowed.index)


def replace_stations(db: Session, p: Principal, train_id: uuid.UUID, activity: ActivityType, body: StationsReplace) -> dict:
    train = _train(db, p, train_id)
    p.require(perm(activity, "config.manage"), train.division_id)
    codes = check_stations(train, body.station_codes)
    order = {r["code"]: i for i, r in enumerate(route_of(train), 1)}
    rows = {s.station_code: s for s in _stations(db, train.id, activity)}
    before = sorted((c for c, s in rows.items() if s.is_active), key=lambda c: order.get(c, len(order) + 1))
    for code in codes:
        row = rows.get(code)
        if row is None:
            db.add(TrainActivityStation(train_id=train.id, activity_type=activity, station_code=code, seq=order[code]))
        elif not row.is_active or row.seq != order[code]:
            row.is_active, row.seq = True, order[code]  # re-added: reactivated, at its place on the route
    for code, row in rows.items():
        if code not in codes and row.is_active:
            row.is_active = False  # kept: the configuration's history stays readable
    if before != codes:
        audit(db, actor_id=p.id, action=f"train.activity.{activity.value}.stations", entity=train, division_id=train.division_id,
              changes={"activity_type": activity.value, "stations": {"from": before, "to": codes}})
    db.flush()
    refresh_for_trains(db, [train.id])
    db.commit()
    return _stations_out(db, train, activity)


# ---- journey tasks -----------------------------------------------------------------------------------------


def _clock(v) -> time | None:
    if isinstance(v, time) or v is None:
        return v
    try:
        hh, mm = str(v).split(":")[:2]
        return time(int(hh), int(mm))
    except ValueError:
        return None


def _day(v) -> date | None:
    try:
        return date.fromisoformat(str(v)) if v else None
    except ValueError:
        return None


def _legs(db: Session, j: Journey) -> list[tuple[int, Train | None, list[dict]]]:
    """(direction, train, stop snapshot) of each leg: the journey's legs when planned, else its two trains."""
    if j.legs:
        return [(leg.direction, db.get(Train, leg.train_id) if leg.train_id else None, list(leg.stops or []))
                for leg in sorted(j.legs, key=lambda leg: leg.direction)]
    out = [(1, db.get(Train, j.train_id), [])]
    if j.linked_train_id:
        out.append((2, db.get(Train, j.linked_train_id), []))
    return out


PREV_FIELDS = ("prev_station_code", "prev_station_name", "prev_planned_date", "prev_planned_arrival",
               "prev_planned_departure", "prev_latitude", "prev_longitude", "prev_is_task")


def _previous_halt(prev: dict | None, task_codes: set[str]) -> dict:
    """The alert point of a station task: the halt before it on the leg (none at the leg's first halt)."""
    if not prev or not prev.get("code"):
        return dict.fromkeys(PREV_FIELDS[:-1]) | dict(prev_is_task=False)
    where = location_of(prev["code"])
    return dict(prev_station_code=prev["code"], prev_station_name=prev.get("name"), prev_planned_date=_day(prev.get("date")),
                prev_planned_arrival=_clock(prev.get("arrival")), prev_planned_departure=_clock(prev.get("departure")),
                prev_latitude=where[0] if where else None, prev_longitude=where[1] if where else None,
                prev_is_task=prev["code"] in task_codes)


def plan(db: Session, j: Journey) -> dict[ActivityType, list[dict]]:
    """What Train Master asks of this journey now, per activity (pure apart from reading; nothing is written)."""
    wanted: dict[ActivityType, list[dict]] = {a: [] for a in ActivityType}
    for direction, train, stops in _legs(db, j):
        if train is None:
            continue
        configs = _configs(db, train.id)
        route = route_of(train)
        order = {r["code"]: i for i, r in enumerate(route)}
        names = {r["code"]: r["name"] for r in route}
        halts, before = {}, {}
        for i, s in enumerate(stops):  # the snapshot lists halts only, in running order
            if s.get("code") not in halts:
                halts[s.get("code")] = s
                before[s.get("code")] = stops[i - 1] if i > 0 else None
        for activity in ActivityType:
            cfg = configs.get(activity)
            if cfg is None or not cfg.enabled:
                continue
            chosen = sorted(_stations(db, train.id, activity, active_only=True),
                            key=lambda s: (order.get(s.station_code, len(order) + s.seq), s.seq))
            codes = {s.station_code for s in chosen}
            for s in chosen:
                halt = halts.get(s.station_code, {})
                wanted[activity].append(dict(
                    direction=direction, train_id=train.id, train_no=train.train_no, station_code=s.station_code,
                    station_name=names.get(s.station_code) or halt.get("name"), planned_date=_day(halt.get("date")),
                    planned_arrival=_clock(halt.get("arrival")), planned_departure=_clock(halt.get("departure")),
                    **_previous_halt(before.get(s.station_code), codes)))
    for rows in wanted.values():
        for i, row in enumerate(rows, 1):  # outbound stations first, then the return ones
            row["seq"] = i
    return wanted


def journey_route(db: Session, j: Journey) -> dict[int, list[dict]]:
    """Per direction, the leg's halts in running order [{code, name}] (its timetable snapshot, else the train's
    route): the stations an emergency station may be chosen from."""
    out: dict[int, list[dict]] = {}
    for direction, train, stops in _legs(db, j):
        halts = [dict(code=s["code"], name=s.get("name")) for s in stops if isinstance(s, dict) and s.get("code")]
        if not halts:
            halts = route_of(train)
        seen, out[direction] = set(), []
        for h in halts:
            if h["code"] not in seen:
                seen.add(h["code"])
                out[direction].append(h)
    return out


def _emergency_task(db: Session, p: Principal, j: Journey, body: StationActivityIn) -> JourneyStationTask:
    """The task of a station the crew added on the journey: the one already listed for that halt (Train Master's,
    or added by another crew member meanwhile), else a new emergency task with the device's id. Not committed."""
    es, activity = body.emergency_station, body.activity_type
    existing = db.scalar(select(JourneyStationTask).where(
        JourneyStationTask.journey_id == j.id, JourneyStationTask.activity_type == activity,
        JourneyStationTask.direction == es.direction, JourneyStationTask.station_code == es.station_code))
    if existing is not None:
        return existing
    legs = {direction: (train, stops) for direction, train, stops in _legs(db, j)}
    train, stops = legs.get(es.direction, (None, []))
    # The leg's halts, or any station of its train's route: offline the device offers the train's route.
    halts = {h["code"]: h for h in [*route_of(train), *journey_route(db, j).get(es.direction, [])]}
    if train is None or es.station_code not in halts:
        raise BusinessRuleViolation("The station is not a halt of this journey", code="station_not_on_route",
                                    details={"stations": [es.station_code]})
    halt = next((s for s in stops if isinstance(s, dict) and s.get("code") == es.station_code), {})
    last = db.scalar(select(func.max(JourneyStationTask.seq)).where(
        JourneyStationTask.journey_id == j.id, JourneyStationTask.activity_type == activity)) or 0
    task = JourneyStationTask(
        id=body.task_id, journey_id=j.id, activity_type=activity, direction=es.direction, train_id=train.id,
        train_no=train.train_no, station_code=es.station_code, station_name=halts[es.station_code].get("name") or halt.get("name"),
        seq=last + 1, planned_date=_day(halt.get("date")), planned_arrival=_clock(halt.get("arrival")),
        planned_departure=_clock(halt.get("departure")), is_active=True, is_emergency=True, prev_is_task=False)
    db.add(task)
    db.flush()
    audit(db, actor_id=p.id, action=f"journey.station_task.{activity.value}.emergency", entity=task, division_id=j.division_id,
          changes={"journey_id": str(j.id), "station_code": es.station_code, "direction": es.direction})
    return task


def frozen(db: Session, journey_id: uuid.UUID, activity: ActivityType) -> bool:
    """Once the journey has a record for the activity its task list no longer follows Train Master."""
    return db.scalar(select(exists().where(StationActivityRecord.journey_id == journey_id,
                                           StationActivityRecord.activity_type == activity))) or False


def refresh(db: Session, j: Journey, today: date | None = None) -> bool:
    """Brings the journey's task lists in line with Train Master, for each activity that has no record yet.
    Idempotent. Tasks are updated in place or deactivated, never deleted. Returns whether anything changed.
    Does not commit."""
    if j.status == JourneyStatus.CANCELLED or j.id is None:
        return False
    changed = False
    wanted = plan(db, j)
    for activity in ActivityType:
        existing = {(t.direction, t.station_code): t for t in db.scalars(select(JourneyStationTask).where(
            JourneyStationTask.journey_id == j.id, JourneyStationTask.activity_type == activity))}
        if frozen(db, j.id, activity):
            # The station list stays as recorded against; only the alert point (previous halt) follows the timetable.
            for row in wanted[activity]:
                task = existing.get((row["direction"], row["station_code"]))
                diff = {k: row[k] for k in PREV_FIELDS if task is not None and getattr(task, k) != row[k]}
                for k, v in diff.items():
                    setattr(task, k, v)
                changed = changed or bool(diff)
            continue
        for row in wanted[activity]:
            task = existing.pop((row["direction"], row["station_code"]), None)
            if task is None:
                db.add(JourneyStationTask(journey_id=j.id, activity_type=activity, is_active=True, **row))
                changed = True
                continue
            diff = {k: v for k, v in row.items() if getattr(task, k) != v}
            if diff or not task.is_active:
                for k, v in diff.items():
                    setattr(task, k, v)
                task.is_active = True
                changed = True
        for task in existing.values():
            if task.is_active:
                task.is_active = False
                changed = True
    if changed:
        db.flush()
    return changed


def refresh_for_trains(db: Session, train_ids, today: date | None = None) -> int:
    """Every journey of these trains (outbound or return) that has not ended. Does not commit."""
    today = today or today_ist()
    ids = list(train_ids)
    if not ids:
        return 0
    journeys = db.scalars(select(Journey).where(
        Journey.end_date >= today, Journey.status != JourneyStatus.CANCELLED,
        or_(Journey.train_id.in_(ids), Journey.linked_train_id.in_(ids)))).unique().all()
    return sum(1 for j in journeys if refresh(db, j, today))


# ---- capture -----------------------------------------------------------------------------------------------


def _geofence(body: StationActivityIn, station_code: str) -> tuple[float | None, list[str]]:
    """Distance from the station, and the location flags. A flag never refuses a record."""
    flags = []
    if body.location_status == LocationStatus.DENIED:
        flags.append("location_denied")
    elif body.location_status == LocationStatus.UNAVAILABLE:
        flags.append("location_unavailable")
    distance = None
    where = location_of(station_code)
    if body.location_status == LocationStatus.OK and where is not None:
        distance = round(_km(where, (body.latitude, body.longitude)) * 1000, 1)
        limit = get_settings().station_geofence_m
        if limit and distance > limit:
            flags.append("far_from_station")
    return distance, flags


def create(db: Session, p: Principal, body: StationActivityIn, *, sync_op_id: uuid.UUID | None = None,
           commit: bool = True) -> tuple[StationActivityRecord, bool]:
    digest = payload_hash(body)
    if (existing := check_replay(db, StationActivityRecord, body.id, digest, "created_by_id", p.id)) is not None:
        return existing, True

    j = db.get(Journey, body.journey_id)
    if j is None or not p.can_access_division(j.division_id):
        raise NotFound("Journey not found")
    activity = body.activity_type
    p.require(perm(activity, "submit"), j.division_id)  # division, then module subscription, then the right
    if not (j.supervisor_id == p.id or is_allocated(db, j.id, p.id)):
        raise Forbidden("Only the journey's supervisor and allocated staff may record this", code="not_journey_staff")
    # Active when it was captured: a record taken offline during the journey still arrives after it ends.
    policy = get_policy(db, j.division_id)
    check_capture_window(j, body.device_timestamp, policy.attendance_late_grace_days)

    task = db.get(JourneyStationTask, body.task_id)
    if task is None and body.emergency_station is not None:
        task = _emergency_task(db, p, j, body)
    if task is None or task.journey_id != j.id:
        raise BusinessRuleViolation("This station is not one of the journey's tasks", code="task_not_found")
    if task.activity_type != activity:
        raise BusinessRuleViolation("The station task belongs to another activity", code="task_activity_mismatch")
    cfg = db.scalar(select(TrainActivity).where(TrainActivity.train_id == task.train_id,
                                                TrainActivity.activity_type == activity)) if task.train_id else None
    if cfg is not None and cfg.remarks_required and not body.remarks:
        raise BusinessRuleViolation("Remarks are required for this train", code="remarks_required")

    kind = PHOTO_KIND[activity]
    photo_ids = [media.claim(db, mid, kind, j.division_id, p.id, required=True, label="Photo") for mid in body.photo_media_ids]
    distance, flags = _geofence(body, task.station_code)
    record = StationActivityRecord(
        **body.model_dump(exclude={"photo_media_ids", "emergency_station", "task_id"}), task_id=task.id,
        division_id=j.division_id, station_code=task.station_code,
        station_distance_m=distance, risk_flags=flags or None, device_id=p.device_id, created_by_id=p.id,
        payload_hash=digest, sync_op_id=sync_op_id,
        photos=[StationActivityPhoto(media_id=mid, position=i) for i, mid in enumerate(photo_ids, 1)])
    db.add(record)
    try:
        db.flush()
    except IntegrityError as exc:
        raise Conflict("A photo is already used by another record", code="media_in_use") from exc
    audit(db, actor_id=p.id, action=f"{OP_TYPE}", entity=record, division_id=j.division_id,
          changes={"activity_type": activity.value, "station_code": task.station_code, "direction": task.direction,
                   "photos": len(photo_ids), "location_status": body.location_status.value, "flags": flags})
    if commit:
        db.commit()
    return record, False


# ---- reading -----------------------------------------------------------------------------------------------


def _names(db: Session, ids) -> dict[uuid.UUID, str]:
    ids = list(set(ids))
    return dict(db.execute(select(User.id, User.name).where(User.id.in_(ids))).all()) if ids else {}


def record_out(r: StationActivityRecord, names: dict | None = None) -> dict:
    return dict(id=r.id, division_id=r.division_id, journey_id=r.journey_id, task_id=r.task_id, activity_type=r.activity_type,
                station_code=r.station_code, remarks=r.remarks, device_timestamp=r.device_timestamp,
                server_timestamp=r.server_timestamp, latitude=r.latitude, longitude=r.longitude,
                gps_accuracy_m=r.gps_accuracy_m, gps_timestamp=r.gps_timestamp, location_status=r.location_status,
                location_name=r.location_name, station_distance_m=r.station_distance_m, risk_flags=r.risk_flags, created_by_id=r.created_by_id,
                created_by_name=(names or {}).get(r.created_by_id), photo_media_ids=r.photo_media_ids, updated_at=r.updated_at)


def _require_read(p: Principal, activity: ActivityType, j: Journey) -> None:
    """Records are read with the activity's read right, or by the journey's own crew holding submit."""
    if not p.has(perm(activity, "submit"), j.division_id):
        p.require(perm(activity, "read"), j.division_id)


def journey_activity(db: Session, p: Principal, journey_id: uuid.UUID, activity: ActivityType) -> dict:
    """A journey's stations for one activity, in order, each with its status and records (online screens)."""
    from app.services.journeys import get_journey

    j = get_journey(db, p, journey_id)
    _require_read(p, activity, j)
    tasks = list(db.scalars(select(JourneyStationTask).where(
        JourneyStationTask.journey_id == j.id, JourneyStationTask.activity_type == activity).order_by(JourneyStationTask.seq)))
    records = list(db.scalars(select(StationActivityRecord).where(
        StationActivityRecord.journey_id == j.id, StationActivityRecord.activity_type == activity)
        .order_by(StationActivityRecord.device_timestamp)))
    names = _names(db, [r.created_by_id for r in records])
    by_task: dict[uuid.UUID, list] = {}
    for r in records:
        by_task.setdefault(r.task_id, []).append(record_out(r, names))
    # An inactive station is shown only when someone recorded it before Train Master dropped it.
    shown = [t for t in tasks if t.is_active or t.id in by_task]
    out = [dict(**{c: getattr(t, c) for c in ("id", "journey_id", "activity_type", "direction", "train_id", "train_no",
                                              "station_code", "station_name", "seq", "planned_date", "planned_arrival",
                                              "planned_departure", "is_active", "is_emergency", "updated_at",
                                              *PREV_FIELDS)},
                status=DONE if t.id in by_task else PENDING, records=by_task.get(t.id, [])) for t in shown]
    remarks = {}
    for t in shown:
        if t.direction not in remarks:
            cfg = db.scalar(select(TrainActivity).where(TrainActivity.train_id == t.train_id,
                                                        TrainActivity.activity_type == activity)) if t.train_id else None
            remarks[t.direction] = bool(cfg and cfg.remarks_required)
    return dict(journey_id=j.id, activity_type=activity, remarks_required=remarks,
                done=sum(1 for t in out if t["status"] == DONE), total=len(out), tasks=out, route=journey_route(db, j))


def report(db: Session, p: Principal, params: PageParams, *, activity: ActivityType, division_id: uuid.UUID | None = None,
           train_id: uuid.UUID | None = None, journey_id: uuid.UUID | None = None, date_from: date | None = None,
           date_to: date | None = None, status: str | None = None, station_code: str | None = None,
           flagged: bool | None = None) -> tuple[list[dict], int]:
    """Station-wise status, one row per journey station task: done/pending, how many records and photos, who
    captured them and when, and whether any was saved without a location fix or flagged. Scoped to the
    divisions where the caller holds the activity's read right and is given this report."""
    if date_from and date_to and date_from > date_to:
        raise BusinessRuleViolation("date_from must not be after date_to", code="invalid_range")
    reported = p.require_any_division("reports.station_activities")
    divisions = [d for d in p.require_any_division(perm(activity, "read")) if d in reported]
    if division_id is not None:
        divisions = [d for d in divisions if d == division_id]
    T, R = JourneyStationTask, StationActivityRecord
    has_record = exists().where(R.task_id == T.id)
    stmt = (select(T, Journey.division_id, Journey.journey_date).join(Journey, Journey.id == T.journey_id)
            .where(Journey.division_id.in_(divisions), T.activity_type == activity, or_(T.is_active.is_(True), has_record)))
    if train_id:
        stmt = stmt.where(or_(Journey.train_id == train_id, Journey.linked_train_id == train_id))
    if journey_id:
        stmt = stmt.where(T.journey_id == journey_id)
    if date_from:
        stmt = stmt.where(Journey.journey_date >= date_from)
    if date_to:
        stmt = stmt.where(Journey.journey_date <= date_to)
    if station_code:
        stmt = stmt.where(T.station_code == station_code.strip().upper())
    if status == DONE:
        stmt = stmt.where(has_record)
    elif status == PENDING:
        stmt = stmt.where(~has_record)
    if flagged is not None:
        bad = exists().where(R.task_id == T.id, or_(R.location_status != LocationStatus.OK, R.risk_flags.is_not(None)))
        stmt = stmt.where(bad if flagged else ~bad)
    total = db.scalar(select(func.count()).select_from(stmt.order_by(None).subquery())) or 0
    rows = db.execute(stmt.order_by(Journey.journey_date.desc(), T.journey_id, T.seq)
                      .limit(params.page_size).offset(params.offset)).all()
    ids = [t.id for t, _, _ in rows]
    records = list(db.scalars(select(R).where(R.task_id.in_(ids)).order_by(R.device_timestamp))) if ids else []
    names = _names(db, [r.created_by_id for r in records])
    by_task: dict[uuid.UUID, list[StationActivityRecord]] = {}
    for r in records:
        by_task.setdefault(r.task_id, []).append(r)
    out = []
    for t, division, journey_date in rows:
        recs = by_task.get(t.id, [])
        out.append(dict(
            task_id=t.id, journey_id=t.journey_id, division_id=division, journey_date=journey_date, train_no=t.train_no,
            direction=t.direction, station_code=t.station_code, station_name=t.station_name, seq=t.seq,
            planned_date=t.planned_date, is_active=t.is_active, is_emergency=t.is_emergency, status=DONE if recs else PENDING, record_count=len(recs),
            photo_count=sum(len(r.photos) for r in recs),
            photos=[dict(media_id=mid, at=r.device_timestamp) for r in recs for mid in r.photo_media_ids],
            captured_by=list(dict.fromkeys(names.get(r.created_by_id, "") for r in recs)),
            first_captured_at=recs[0].device_timestamp if recs else None,
            last_captured_at=recs[-1].device_timestamp if recs else None,
            last_received_at=max(r.server_timestamp for r in recs) if recs else None,
            location_flagged=any(r.location_status != LocationStatus.OK or r.risk_flags for r in recs),
            location_statuses=list(dict.fromkeys(r.location_status for r in recs)),
            far_from_station=any("far_from_station" in (r.risk_flags or []) for r in recs)))
    return out, total


# ---- pull (GET /sync/changes) ------------------------------------------------------------------------------


def _readable(p: Principal, division_id: uuid.UUID) -> set[ActivityType]:
    return {a for a in ActivityType if p.has(perm(a, "read"), division_id) or p.has(perm(a, "submit"), division_id)}


def changes_for_device(db: Session, p: Principal, divisions: list[uuid.UUID], journeys: list[Journey], after: datetime | None) -> dict:
    """The station activity rows a device needs, as new keys of GET /sync/changes: Train Master configuration of
    the caller's divisions, and for the journeys it is sent, every task and every crew member's records with
    their photo links (never the photo bytes). Inactive stations and tasks are sent so the device drops them."""

    def newer(col):
        return [col > after] if after else []

    readable = {d: _readable(p, d) for d in divisions}
    allowed = [d for d, acts in readable.items() if acts]
    if not allowed:
        return dict(train_activities=[], train_activity_stations=[], journey_station_tasks=[],
                    station_activity_records=[], station_activity_photos=[])
    trains = select(Train.id).where(Train.division_id.in_(allowed))
    configs = db.scalars(select(TrainActivity).where(TrainActivity.train_id.in_(trains), *newer(TrainActivity.updated_at))).all()
    stations = db.scalars(select(TrainActivityStation).where(TrainActivityStation.train_id.in_(trains),
                                                             *newer(TrainActivityStation.updated_at))).all()
    division_of = {t.id: t.division_id for t in db.execute(select(Train.id, Train.division_id).where(Train.id.in_(trains))).all()}
    ok = lambda division, activity: division in readable and activity in readable[division]  # noqa: E731
    jdiv = {j.id: j.division_id for j in journeys}
    tasks = records = []
    if jdiv:
        tasks = db.scalars(select(JourneyStationTask).where(JourneyStationTask.journey_id.in_(list(jdiv)),
                                                            *newer(JourneyStationTask.updated_at))).all()
        records = db.scalars(select(StationActivityRecord).where(StationActivityRecord.journey_id.in_(list(jdiv)),
                                                                 *newer(StationActivityRecord.updated_at))).all()
    tasks = [t for t in tasks if ok(jdiv[t.journey_id], t.activity_type)]
    records = [r for r in records if ok(jdiv[r.journey_id], r.activity_type)]
    names = _names(db, [r.created_by_id for r in records])

    def cfg_out(c):
        return dict(train_id=c.train_id, activity_type=c.activity_type.value, enabled=c.enabled, remarks_required=c.remarks_required,
                    updated_at=c.updated_at.isoformat())

    def station_out(s):
        return dict(id=s.id, train_id=s.train_id, activity_type=s.activity_type.value, station_code=s.station_code, seq=s.seq,
                    is_active=s.is_active, updated_at=s.updated_at.isoformat())

    def task_out(t):
        return dict(id=t.id, journey_id=t.journey_id, activity_type=t.activity_type.value, direction=t.direction,
                    train_id=t.train_id, train_no=t.train_no, station_code=t.station_code, station_name=t.station_name,
                    seq=t.seq, planned_date=t.planned_date.isoformat() if t.planned_date else None,
                    planned_arrival=t.planned_arrival.strftime("%H:%M") if t.planned_arrival else None,
                    planned_departure=t.planned_departure.strftime("%H:%M") if t.planned_departure else None,
                    is_active=t.is_active, is_emergency=t.is_emergency, updated_at=t.updated_at.isoformat(),
                    prev_station_code=t.prev_station_code, prev_station_name=t.prev_station_name,
                    prev_planned_date=t.prev_planned_date.isoformat() if t.prev_planned_date else None,
                    prev_planned_arrival=t.prev_planned_arrival.strftime("%H:%M") if t.prev_planned_arrival else None,
                    prev_planned_departure=t.prev_planned_departure.strftime("%H:%M") if t.prev_planned_departure else None,
                    prev_latitude=t.prev_latitude, prev_longitude=t.prev_longitude, prev_is_task=t.prev_is_task)

    def json_ready(d: dict) -> dict:
        return {k: (str(v) if isinstance(v, uuid.UUID) else v.isoformat() if isinstance(v, datetime) else
                    v.value if isinstance(v, (ActivityType, LocationStatus)) else v) for k, v in d.items()}

    return dict(
        train_activities=[json_ready(cfg_out(c)) for c in configs if ok(division_of.get(c.train_id), c.activity_type)],
        train_activity_stations=[json_ready(station_out(s)) for s in stations if ok(division_of.get(s.train_id), s.activity_type)],
        journey_station_tasks=[json_ready(task_out(t)) for t in tasks],
        station_activity_records=[json_ready({k: v for k, v in record_out(r, names).items() if k != "photo_media_ids"})
                                  for r in records],
        station_activity_photos=[dict(record_id=str(r.id), media_id=str(ph.media_id), position=ph.position)
                                 for r in records for ph in r.photos],
    )


def journeys_for_device(db: Session, p: Principal, divisions: list[uuid.UUID], since_date: date) -> list[Journey]:
    """The journeys /sync/changes may send this caller (as sync.changes chooses them), regardless of whether the
    journey itself changed since the cursor: a task or a crew member's record can change without it."""
    from app.services.journeys import can_see

    full = [d for d in divisions if p.has("journeys.read_all", d)]
    involved = or_(Journey.supervisor_id == p.id, Journey.id.in_(select(StaffAllocation.journey_id).where(StaffAllocation.user_id == p.id)))
    stmt = select(Journey).where(Journey.division_id.in_(divisions), Journey.end_date >= since_date,
                                 or_(Journey.division_id.in_(full), involved) if full else involved)
    return [j for j in db.scalars(stmt).unique() if j.supervisor_id is not None and can_see(db, p, j)]
