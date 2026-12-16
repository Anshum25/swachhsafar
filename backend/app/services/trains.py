import uuid
from datetime import datetime, time, timedelta

from sqlalchemy import exists, func, select
from sqlalchemy.orm import Session, selectinload

from app.errors import BusinessRuleViolation, NotFound
from app.models import (Attendance, Complaint, Division, Inspection, InventoryTransaction, Journey, JourneyCoach,
                        JourneyStatus, PassengerFeedback, RailwayFeedback, Train, TrainCoach)
from app.services.journeys import derive_dates
from app.timeutil import IST, today_ist, utcnow
from app.schemas.common import PageParams
from app.schemas.trains import CoachesReplace, CoachIn, TrainCreate, TrainUpdate, one_way_days
from app.security.principal import Principal
from app.services import feedback_plan, route_window
from app.services.common import audit, commit_or_conflict, diff, flush_or_conflict, paginate


def _coach_rows(coaches: list[CoachIn]) -> list[TrainCoach]:
    return [TrainCoach(code=c.code, classification=c.classification, position=i) for i, c in enumerate(coaches, 1)]


def get_train(db: Session, p: Principal, train_id: uuid.UUID, permission: str = "trains.read") -> Train:
    """A deleted train can still be read (journeys and reports name it) but no longer changed."""
    train = db.get(Train, train_id)
    if train is None or not p.can_access_division(train.division_id):
        raise NotFound("Train not found")
    p.require(permission, train.division_id)
    if train.deleted_at is not None and permission != "trains.read":
        raise NotFound("This train is deleted", code="train_deleted")
    return train


def _cancel_coming_journeys(db: Session, p: Principal, train: Train, reason: str) -> int:
    """Cancels the train's journeys that start after today, with their credits given back, as cancelling each one
    would (services/journeys.cancel_journey). Journeys that started today or earlier stay: they are running or history."""
    from app.services.clients import refund_journey  # late: clients is heavy and trains is imported early

    coming = db.scalars(select(Journey).where(Journey.train_id == train.id, Journey.status != JourneyStatus.CANCELLED,
                                              Journey.journey_date > today_ist())).all()
    for j in coming:
        j.status, j.cancelled_at, j.cancelled_by_id, j.cancel_reason = JourneyStatus.CANCELLED, utcnow(), p.id, reason
        refunded = refund_journey(db, j.division_id, j.id, note=f"Journey cancelled: {reason}")
        audit(db, actor_id=p.id, action="journey.cancel", entity=j, division_id=j.division_id,
              changes={"reason": reason, "credits_refunded": refunded})
    return len(coming)


def delete_train(db: Session, p: Principal, train_id: uuid.UUID) -> int:
    """Takes the train out of the Train Master: it leaves every list and picker and plans no journey. The row stays,
    so journeys, reports and records made with it are unchanged, and adding the number again brings it back
    (create_train). Journeys starting after today are cancelled and refunded. Returns how many were cancelled."""
    train = get_train(db, p, train_id, "trains.manage")
    cancelled = _cancel_coming_journeys(db, p, train, f"Train {train.train_no} deleted")
    train.deleted_at, train.is_active, train.auto_journeys = utcnow(), False, False
    # Another train that comes back as this one no longer points at it.
    for t in db.scalars(select(Train).where(Train.return_train_id == train.id)):
        t.return_train_id = None
    audit(db, actor_id=p.id, action="train.delete", entity=train, division_id=train.division_id,
          changes={"train_no": train.train_no, "journeys_cancelled": cancelled})
    commit_or_conflict(db, "Could not delete the train")
    return cancelled


# ---- station-wise attendance ------------------------------------------------------------------------------

# The five stages every journey had before trains could name their attendance stations. Still the plan of a
# train with no configuration, and how records taken before migration 0021 are read.
LEGACY_STAGES: tuple[tuple[str, str], ...] = (
    ("source", "Source"), ("enroute", "Enroute 1"), ("destination", "Destination"), ("enroute", "Enroute 2"),
    ("end", "End"))


def legacy_stages() -> list[dict]:
    return [dict(stage=i, kind=kind, label=label, station_code=None, station_name=None)
            for i, (kind, label) in enumerate(LEGACY_STAGES, 1)]


def is_configured(train: Train) -> bool:
    return bool(train.attendance_station_count and train.attendance_station_codes)


def _route(train: Train) -> list[dict]:
    return [r for r in (train.route_stations or []) if isinstance(r, dict) and r.get("code")]


# The standard stages of a train whose attendance is not configured: going out Source, Enroute, Destination, and
# coming back Source, Enroute, End. leg 1 = with the train, leg 2 = back with its return train.
STANDARD_STAGES: tuple[tuple[str, str, int], ...] = (
    ("source", "Source", 1), ("enroute", "Enroute", 1), ("destination", "Destination", 1),
    ("source", "Return source", 2), ("enroute", "Return enroute", 2), ("end", "End", 2))

_RETURN_TRAIN = object()


def standard_stages() -> list[dict]:
    return [dict(stage=i, kind=kind, label=label, leg=leg, station_code=None, station_name=None)
            for i, (kind, label, leg) in enumerate(STANDARD_STAGES, 1)]


def leg_split(count: int) -> tuple[int, int]:
    """A number of attendances over the round trip: (going out, coming back). Half each way; the extra one of an
    odd number is taken going out."""
    up = (count + 1) // 2
    return up, count - up


def _leg_defaults(n: int, back: bool) -> list[tuple[str, str]]:
    """The default (kind, label) of each attendance of one leg: Source, Enroute 1 .. Enroute k, Destination going
    out; Return source, Return enroute 1 .. k, End coming back. One enroute is plain "Enroute", as in
    STANDARD_STAGES, so six attendances read exactly as the six standard stages."""
    if n <= 0:
        return []
    first, mid, last = (("source", "Return source"), "Return enroute", ("end", "End")) if back \
        else (("source", "Source"), "Enroute", ("destination", "Destination"))
    if n == 1:
        return [first]
    middle = n - 2
    mids = [("enroute", mid if middle == 1 else f"{mid} {i}") for i in range(1, middle + 1)]
    return [first, *mids, last]


def default_stage_names(count: int) -> list[str]:
    up, down = leg_split(count)
    return [label for _, label in _leg_defaults(up, False) + _leg_defaults(down, True)]


def count_stages(count: int, names: list | None = None) -> list[dict]:
    """A number of attendances without stations: half going out with the train (leg 1), half coming back with its
    return train (leg 2), each with Train Master's name for it or its default name."""
    up, down = leg_split(count)
    kinds = [(kind, label, 1) for kind, label in _leg_defaults(up, False)] + \
            [(kind, label, 2) for kind, label in _leg_defaults(down, True)]
    names = list(names or [])
    return [dict(stage=i, kind=kind, label=(names[i - 1] if i <= len(names) and names[i - 1] else label), leg=leg,
                 station_code=None, station_name=None)
            for i, (kind, label, leg) in enumerate(kinds, 1)]


def check_stage_names(count: int, names: list | None) -> list | None:
    """Train Master's attendance names for `count` attendances without stations: one per attendance, in stage
    order. Every name empty is the same as none. Raises BusinessRuleViolation."""
    if not names:
        return None
    if len(names) != count:
        raise BusinessRuleViolation(f"Give a name for each of the {count} attendances ({len(names)} given)",
                                    code="attendance_names_mismatch", details={"required": count, "given": len(names)})
    names = [n or None for n in names]
    return names if any(names) else None


def attendance_plan(train: Train, return_offset_days: int | None = None, back=_RETURN_TRAIN) -> list[dict]:
    """The attendance stages of a journey of this train, over the whole round trip.

    Configured stations: the outbound ones in route order (leg 1), then the return train's (leg 2), numbered
    through. With a count but no stations, that many stages split over the two legs, named by Train Master
    (count_stages). A train with neither has the six standard stages (STANDARD_STAGES).

    `back` is the train the journey comes back on (by default the train's return train) and
    `return_offset_days` the days from the journey's departure to the return's: the way back's closing times
    are read from the return train's timetable on that day. When the return train's departure is known, each
    going stage carries it (leg_ends_*): from then on a going stage not taken is missed (stage_missed)."""
    if back is _RETURN_TRAIN:
        back = train.return_train
    if not train.attendance_station_count:
        plan = standard_stages()
    elif not is_configured(train):
        plan = count_stages(train.attendance_station_count, train.attendance_stage_names)
    else:
        route = _route(train)
        names = {r["code"]: r.get("name") or r["code"] for r in route}
        order = {r["code"]: i for i, r in enumerate(route)}
        codes = sorted(train.attendance_station_codes, key=lambda c: order.get(c, len(order)))
        until = valid_until_of(route, codes, train.attendance_valid_until)
        closes = _closing_times(train)
        plan = [dict(stage=i, kind="station", label=names.get(c, c), station_code=c, station_name=names.get(c, c),
                     valid_until_code=until.get(c), valid_until_name=names.get(until.get(c)) if until.get(c) else None,
                     window=station_window(route, codes, c, until.get(c)), leg=1,
                     **closes.get(until.get(c), dict(closes_day=None, closes_time=None)))
                for i, c in enumerate(codes, 1)]
        plan += _return_stages(train, back, return_offset_days, len(plan) + 1)
    if any(s.get("leg") == 2 for s in plan) and back is not None and back.start_time and return_offset_days is not None:
        for s in plan:
            if s.get("leg") == 1:
                s["leg_ends_time"], s["leg_ends_day"] = back.start_time.strftime("%H:%M"), return_offset_days + 1
    return plan


def _return_stages(train: Train, back: Train | None, offset: int | None, first: int) -> list[dict]:
    """The way back's station stages (leg 2): Train Master's return stations that are on `back`'s route, in its
    order, each open as far as Train Master's way-back window says (attendance_return_valid_until), by default
    until the next."""
    if back is None or not train.attendance_return_station_codes:
        return []
    route = _route(back)
    order = _first_index(route)
    names = {r["code"]: r.get("name") or r["code"] for r in route}
    codes = sorted((c for c in train.attendance_return_station_codes if c in order), key=order.get)
    until = valid_until_of(route, codes, train.attendance_return_valid_until)
    closes = _closing_times(back)
    out = []
    for i, c in enumerate(codes, first):
        close = closes.get(until.get(c)) or {}
        known = offset is not None and close.get("closes_day")
        out.append(dict(stage=i, kind="station", label=names.get(c, c), station_code=c, station_name=names.get(c, c),
                        valid_until_code=until.get(c), valid_until_name=names.get(until.get(c)) if until.get(c) else None,
                        window=station_window(route, codes, c, until.get(c)), leg=2,
                        closes_time=close.get("closes_time") if known else None,
                        closes_day=close["closes_day"] + offset if known else None))
    return out


def journey_plan(db: Session, train: Train, journey_date, linked_journey_date, linked_train_id) -> list[dict]:
    """attendance_plan for one journey: back with its own linked train (else the train's return train), on its
    own return date."""
    back = db.get(Train, linked_train_id) if linked_train_id else train.return_train
    offset = (linked_journey_date - journey_date).days if linked_journey_date and journey_date else None
    return attendance_plan(train, offset, back)


def _closing_times(train: Train) -> dict[str, dict]:
    """When the train is timetabled to leave each station, as {code: {closes_day, closes_time}}.

    A stage closes when the train leaves the last station it stays open at, which is what tells the app an
    attendance was missed rather than still to come. The clock is stored with the stage, not a datetime, so
    it holds for whichever day the journey runs: `closes_day` counts from the day the train leaves its first
    station (1), matching TrainStop.departure_day. A station the route visits twice keeps its first halt,
    the same one valid_until_choices and the window are built from (_first_index). Empty for a train whose
    timetable has not been read -- the stage then has no deadline and is never counted as missed."""
    out: dict[str, dict] = {}
    for stop in sorted(train.stops or [], key=lambda s: s.seq):
        clock = stop.departure or stop.arrival      # the last station of a route has no departure
        day = stop.departure_day if stop.departure else stop.arrival_day
        if clock is None or day is None or stop.station_code in out:
            continue
        out[stop.station_code] = dict(closes_day=day, closes_time=clock.strftime("%H:%M"))
    return out


def station_window(route: list[dict], codes: list[str], code: str, until: str | None) -> dict | None:
    """The route path the attendance at `code` may be taken on (services/route_window), or None when the
    stations have no known location."""
    choices = valid_until_choices(route, codes, code)
    if not choices or until not in choices:
        return None
    start = _first_index(route)[code]
    return route_window.build_window(route, start, start + choices.index(until))


def window_of(j: Journey, planned: dict) -> dict | None:
    """A stage's window. A station stage planned before windows existed (no "window" key) gets one from the
    train's current route and configuration."""
    if "window" in planned or planned.get("leg") == 2 or not planned.get("station_code") or j.train is None:
        return planned.get("window")
    train = j.train
    route = _route(train)
    codes = [c for c in (train.attendance_station_codes or []) if c in _first_index(route)]
    if planned["station_code"] not in codes:
        return None
    until = valid_until_of(route, codes, train.attendance_valid_until).get(planned["station_code"])
    return station_window(route, codes, planned["station_code"], until)


def _first_index(route: list[dict]) -> dict[str, int]:
    order: dict[str, int] = {}
    for i, r in enumerate(route):
        order.setdefault(r["code"], i)
    return order


def valid_until_choices(route: list[dict], codes: list[str], code: str) -> list[str]:
    """The stations the attendance opening at `code` may stay open until: from that station through the next
    attendance station (the last attendance: to the end of the route), in route order.

    The next attendance station is included, so an attendance stays open over the whole leg between the two
    -- a staff member anywhere between Burhanpur and Khirkiya can still mark the Burhanpur attendance. The
    two legs therefore overlap at that station, which is intended: arriving at the next station is the
    moment its own attendance opens, not the moment the previous one is already too late."""
    order = _first_index(route)
    if code not in order:
        return []
    start = order[code]
    later = [order[c] for c in codes if c in order and order[c] > start]
    stop = min(later) + 1 if later else len(route)
    return [r["code"] for r in route[start:stop]]


def valid_until_of(route: list[dict], codes: list[str], chosen: dict | None) -> dict[str, str]:
    """Each attendance station's last station: the office's choice when it still fits the route and the other
    stations, otherwise the default (the last of its choices)."""
    out = {}
    for c in codes:
        choices = valid_until_choices(route, codes, c)
        if choices:
            pick = (chosen or {}).get(c)
            out[c] = pick if pick in choices else choices[-1]
    return out


def check_valid_until(train: Train | None, codes: list[str], chosen: dict) -> dict[str, str]:
    """The office's "valid until" stations, validated against the configured stations on `train`'s route (for the
    way back: the return train's). Raises BusinessRuleViolation. Returns only the stations given."""
    route = _route(train) if train is not None else []
    unknown = [c for c in chosen if c not in codes]
    if unknown:
        raise BusinessRuleViolation("A valid-until station is given for a station that is not an attendance station",
                                    code="valid_until_unknown_station", details={"stations": unknown})
    for c, until in chosen.items():
        if until not in valid_until_choices(route, codes, c):
            raise BusinessRuleViolation(
                f"The attendance at {c} can stay open only from {c} up to the station before the next attendance "
                f"station", code="valid_until_out_of_range", details={"station": c, "valid_until": until})
    return {c: chosen[c] for c in codes if c in chosen}


def stages_of(j: Journey) -> list[dict]:
    """A journey's own attendance stages; journeys created before migration 0021 have the legacy five."""
    return j.attendance_stages or legacy_stages()


def selectable_stations(train: Train) -> list[dict]:
    """Stations attendance can be configured at: every station of the route, first and last included."""
    return _route(train)


def check_return_stations(train: Train, codes: list[str]) -> list[str]:
    """The way back's stations, validated against the return train's route and in its order."""
    back = train.return_train
    route = [r["code"] for r in _route(back)] if back is not None else []
    if not route:
        raise BusinessRuleViolation("This train has no return train with a known route to choose stations from",
                                    code="return_route_unknown")
    codes = [str(c).strip().upper() for c in codes]
    if len(codes) != len(set(codes)):
        raise BusinessRuleViolation("A station can be selected only once on the way back", code="duplicate_station")
    outside = [c for c in codes if c not in route]
    if outside:
        raise BusinessRuleViolation("Return stations must be on the return train's route", code="station_not_on_route",
                                    details={"stations": outside})
    return sorted(codes, key=route.index)


def check_attendance_config(train: Train, count: int, codes: list[str], return_codes: list[str] | None = None) -> list[str]:
    """The configured stations, validated and in route order: with `return_codes`, the outbound ones and those
    together make `count`. Raises BusinessRuleViolation."""
    allowed = [r["code"] for r in selectable_stations(train)]
    if not allowed:
        raise BusinessRuleViolation("This train's route is not known yet; load its route before choosing stations",
                                    code="route_unknown")
    codes = [str(c).strip().upper() for c in codes]
    if len(codes) != len(set(codes)):
        raise BusinessRuleViolation("A station can be selected only once", code="duplicate_station")
    back = len(return_codes or [])
    if count - back > len(allowed):
        raise BusinessRuleViolation(f"The route has only {len(allowed)} stations",
                                    code="attendance_count_exceeds_route", details={"available": len(allowed)})
    outside = [c for c in codes if c not in allowed]
    if outside:
        raise BusinessRuleViolation("Selected stations must be on this train's route", code="station_not_on_route",
                                    details={"stations": outside})
    if len(codes) + back != count:
        raise BusinessRuleViolation(f"Select exactly {count} stations ({len(codes) + back} selected)",
                                    code="attendance_count_mismatch", details={"required": count, "selected": len(codes) + back})
    return sorted(codes, key=allowed.index)


def refresh_journey_plans(db: Session, train: Train) -> int:
    """Gives the train's journeys that have no attendance yet the train's current stages. A journey where
    anyone has marked attendance keeps the stages it had, so no record changes meaning."""
    journeys = db.scalars(select(Journey).where(
        Journey.train_id == train.id, Journey.status != JourneyStatus.CANCELLED,
        ~exists().where(Attendance.journey_id == Journey.id))).unique().all()
    changed = 0
    for j in journeys:
        plan = journey_plan(db, train, j.journey_date, j.linked_journey_date, j.linked_train_id)
        if j.attendance_stages != plan:
            j.attendance_stages = plan
            changed += 1
    return changed


def set_route(train: Train, route) -> None:
    """route: ((code, name), ...) in running order, as RailRadar's schedule gives it."""
    if route:
        train.route_stations = [dict(code=c, name=n) for c, n in route]


def refresh_route(db: Session, p: Principal, train_id: uuid.UUID, provider) -> Train:
    """Reads the train's stations from its RailRadar schedule (the same page office setup reads)."""
    from app.providers.railradar import RailRadarError

    train = get_train(db, p, train_id, "trains.manage")
    if train.schedule_status == "manual":
        raise BusinessRuleViolation("This train's route was entered by hand; RailRadar is not read for it",
                                    code="manual_route")
    try:
        run = provider.train_run(train.train_no.split(" / ")[0].strip())
    except RailRadarError as exc:
        raise BusinessRuleViolation(f"The train's route could not be read: {exc}", code="route_unavailable") from exc
    if len(run.route) < 2:
        raise BusinessRuleViolation("RailRadar lists no stations for this train", code="route_unavailable")
    set_route(train, run.route)
    audit(db, actor_id=p.id, action="train.route.refresh", entity=train, division_id=train.division_id,
          changes={"stations": [c for c, _ in run.route]})
    if is_configured(train):
        db.flush()
        refresh_journey_plans(db, train)
    db.commit()
    return train


def create_train(db: Session, p: Principal, body: TrainCreate) -> Train:
    p.require("trains.manage", body.division_id)
    division = db.get(Division, body.division_id)
    if division is None or not division.is_active:
        raise BusinessRuleViolation("Division is not active")
    deleted = db.scalar(select(Train).where(Train.division_id == body.division_id, Train.train_no == body.train_no,
                                            Train.deleted_at.is_not(None)))
    if deleted is not None:
        # The number of a deleted train: that train comes back with the settings given (one train per number and
        # division, so its old journeys and the new ones stay together).
        for k, v in body.model_dump(exclude={"coaches"}).items():
            setattr(deleted, k, v)
        deleted.coaches.clear()
        db.flush()  # old positions go before the new ones arrive (unique train_id, position)
        deleted.coaches.extend(_coach_rows(body.coaches))
        deleted.deleted_at, deleted.is_active = None, True
        _check_feedback_config(deleted)
        _check_inspection_layout(deleted)
        audit(db, actor_id=p.id, action="train.restore", entity=deleted, division_id=deleted.division_id,
              changes=body.model_dump(mode="json"))
        commit_or_conflict(db, "Train number already exists in this division")
        return deleted
    train = Train(**body.model_dump(exclude={"coaches"}), coaches=_coach_rows(body.coaches))
    _check_feedback_config(train)
    _check_inspection_layout(train)
    db.add(train)
    flush_or_conflict(db, "Train number already exists in this division")
    audit(db, actor_id=p.id, action="train.create", entity=train, division_id=train.division_id, changes=body.model_dump(mode="json"))
    commit_or_conflict(db, "Train number already exists in this division")
    return train


def update_train(db: Session, p: Principal, train_id: uuid.UUID, body: TrainUpdate) -> Train:
    train = get_train(db, p, train_id, "trains.manage")
    updates = body.model_dump(exclude_unset=True)
    if "operational_days" in updates and "duration_days" not in updates:
        updates["duration_days"] = one_way_days(updates["operational_days"])
    before = updates.get("before_inspection_enabled", train.before_inspection_enabled)
    after = updates.get("after_inspection_enabled", train.after_inspection_enabled)
    if not (before or after):
        raise BusinessRuleViolation("At least one inspection phase must be enabled")
    replans = False
    if set(ATTENDANCE_CONFIG) & updates.keys():
        count = updates.get("attendance_station_count", train.attendance_station_count)
        if count is None:
            updates["attendance_station_count"] = updates["attendance_station_codes"] = None
            updates["attendance_valid_until"] = updates["attendance_return_station_codes"] = None
            updates["attendance_return_valid_until"] = None
            updates["attendance_stage_names"] = None
        else:
            updates["attendance_station_count"] = count
            codes = updates.get("attendance_station_codes", train.attendance_station_codes)
            back = updates.get("attendance_return_station_codes", train.attendance_return_station_codes) if codes else None
            back = updates["attendance_return_station_codes"] = check_return_stations(train, back) if back else None
            # No stations: `count` numbered stages. Stations: exactly `count` of them, going and coming back.
            codes = updates["attendance_station_codes"] = check_attendance_config(train, count, codes, back) if codes else None
            if codes:
                updates["attendance_stage_names"] = None   # station stages are named after their stations
            elif "attendance_stage_names" in updates:
                updates["attendance_stage_names"] = check_stage_names(count, updates["attendance_stage_names"])
            elif train.attendance_stage_names and len(train.attendance_stage_names) != count:
                updates["attendance_stage_names"] = None   # a new number: the old names no longer line up
            if not codes:
                updates["attendance_valid_until"] = None
            elif "attendance_valid_until" in updates:
                updates["attendance_valid_until"] = check_valid_until(train, codes, updates["attendance_valid_until"] or {}) or None
            elif train.attendance_valid_until:
                # The stations changed without new windows: keep the choices that still fit, the rest go to default.
                kept = {c: u for c, u in train.attendance_valid_until.items()
                        if c in codes and u in valid_until_choices(_route(train), codes, c)}
                updates["attendance_valid_until"] = kept or None
            if not back:
                updates["attendance_return_valid_until"] = None
            elif "attendance_return_valid_until" in updates:
                updates["attendance_return_valid_until"] = check_valid_until(
                    train.return_train, back, updates["attendance_return_valid_until"] or {}) or None
            elif train.attendance_return_valid_until:
                route = _route(train.return_train)
                kept = {c: u for c, u in train.attendance_return_valid_until.items()
                        if c in back and u in valid_until_choices(route, back, c)}
                updates["attendance_return_valid_until"] = kept or None
        replans = tuple(updates.get(k, getattr(train, k)) for k in ATTENDANCE_CONFIG) != tuple(
            getattr(train, k) for k in ATTENDANCE_CONFIG)
    audit(db, actor_id=p.id, action="train.update", entity=train, division_id=train.division_id, changes=diff(train, updates))
    old_times = {k: getattr(train, k) for k in JOURNEY_TIMES}
    if any(updates.get(k, getattr(train, k)) != getattr(train, k) for k in ("railway_feedback_target", "outbound_down")):
        # Journeys show the train's number and Up / Down names: touched so offline devices syncing by updated_at
        # pick them up.
        for j in db.scalars(select(Journey).where(Journey.train_id == train.id, Journey.status != JourneyStatus.CANCELLED,
                                                  Journey.end_date >= today_ist())):
            j.updated_at = func.now()
    if updates.get("is_active") is False and train.is_active:
        # A train taken out of service runs no more: what was planned after today is cancelled and refunded.
        _cancel_coming_journeys(db, p, train, f"Train {train.train_no} deactivated")
    for k, v in updates.items():
        setattr(train, k, v)
    _check_feedback_config(train)
    _check_inspection_layout(train)
    _sync_journeys(db, p, train, updates, old_times)
    if (FEEDBACK_CONFIG | set(JOURNEY_LENGTH) | {"is_active"}) & updates.keys():
        db.flush()
        # Journeys not ended take the new targets on the days still ahead; days begun keep theirs, and no
        # feedback record is touched (services/feedback_plan).
        n = feedback_plan.refresh_for_trains(db, [train.id])
        if n:
            audit(db, actor_id=p.id, action="train.feedback_targets.sync", entity=train, division_id=train.division_id,
                  changes={"journeys_updated": n})
    if replans:
        db.flush()
        refresh_journey_plans(db, train)
    db.commit()
    return train


# Train Master settings that shape the attendance stages of its journeys.
ATTENDANCE_CONFIG = ("attendance_station_count", "attendance_station_codes", "attendance_valid_until",
                     "attendance_return_station_codes", "attendance_return_valid_until", "attendance_stage_names")

# Train Master settings that shape the passenger feedback targets of its journeys.
FEEDBACK_CONFIG = {"feedback_enabled", "feedback_daily_target", "feedback_coach_daily_target", "feedback_min_daily",
                   "feedback_from_day", "feedback_to_day", "feedback_days", "feedback_targets_active"}


def _check_inspection_layout(train: Train) -> None:
    """Day-wise rounds give days x rounds columns, which must fit an inspection's day (at most 30)."""
    from app.services.inspections import MAX_GRID_COLUMNS, inspection_days
    if inspection_days(train) > MAX_GRID_COLUMNS:
        raise BusinessRuleViolation(
            f"Day-wise: operational days x rounds per day can be at most {MAX_GRID_COLUMNS}",
            code="too_many_inspection_columns")


def _check_feedback_config(train: Train) -> None:
    """The rules the database also checks, answered as a clear 422 instead of a constraint error."""
    if train.feedback_min_daily is not None and train.feedback_daily_target is not None \
            and train.feedback_min_daily > train.feedback_daily_target:
        raise BusinessRuleViolation("The daily minimum cannot be above the daily feedback target",
                                    code="feedback_min_above_target")
    if train.feedback_to_day is not None and train.feedback_to_day < (train.feedback_from_day or 1):
        raise BusinessRuleViolation("Feedback collection cannot end before it starts", code="feedback_window_order")


# Train fields each journey snapshots that only shape its inspections (not its dates).
JOURNEY_SETTINGS = ("inspection_rounds_per_day", "inspection_columns", "before_inspection_enabled",
                    "after_inspection_enabled", "daywise")
# Train fields that also set a journey's dates (services/journeys.derive_dates).
JOURNEY_LENGTH = ("duration_days", "operational_days")
# Train times a journey copies unless it was given its own (services/journeys.create_journey).
JOURNEY_TIMES = ("start_time", "end_time", "return_start_time", "return_end_time")
RETURN_TIMES = ("return_start_time", "return_end_time")


def _sync_journeys(db: Session, p: Principal, train: Train, updates: dict, old_times: dict) -> None:
    """Journeys nothing has been recorded on yet (_untouched_journeys) follow the train's edited settings, as
    they do its coaches. The inspection layout (JOURNEY_SETTINGS: rounds, inspections, phases) also reaches a
    journey that has records, as long as it is not over: inspections already taken keep their column and row,
    and one outside the new grid stays in the inspection records without a cell.

    Duration and operational days follow only on a train dated by duration_days (no schedule read from the
    railway: railway.journey_dates ignores them otherwise). A journey whose linked date and end date are the
    ones duration_days gives is re-dated; one whose dates somebody set by hand, or that has a linked train
    or outbound end date, keeps them. A journey the new length would end before today is left as it is,
    so an edit never drops a running journey into history.

    A time follows only where the journey still has the train's previous time, so times somebody gave the
    journey itself are kept; return times also stay on a journey with a linked train (they are that train's)."""
    settings = {k: v for k, v in updates.items() if k in JOURNEY_SETTINGS}
    length = {k: v for k, v in updates.items() if k in JOURNEY_LENGTH} if train.arrival_days is None else {}
    times = {k: v for k, v in updates.items() if k in JOURNEY_TIMES and v != old_times[k]}
    if not (settings or length or times):
        return
    today = today_ist()
    updated, redated, kept = [], [], []
    untouched = _untouched_journeys(db, train.id)
    clean = {j.id for j in untouched}
    if settings:
        untouched += [j for j in db.scalars(select(Journey).where(
            Journey.train_id == train.id, Journey.status != JourneyStatus.CANCELLED, Journey.end_date >= today))
            if j.id not in clean]
    for j in untouched:
        changes = dict(settings)
        if j.id not in clean:  # has records: only the inspection layout follows
            changes = {k: v for k, v in changes.items() if getattr(j, k) != v}
            if changes:
                for k, v in changes.items():
                    setattr(j, k, v)
                j.updated_at = func.now()
                updated.append(str(j.id))
            continue
        changes.update({k: v for k, v in times.items()
                        if getattr(j, k) == old_times[k] and not (k in RETURN_TIMES and j.linked_train_id is not None)})
        if length:
            duration = length.get("duration_days", j.duration_days)
            derived = (j.linked_train_id is None and j.outbound_end_date is None
                       and (j.linked_journey_date, j.end_date) == derive_dates(j.journey_date, j.duration_days))
            linked, end = derive_dates(j.journey_date, duration) if derived else (j.linked_journey_date, j.end_date)
            if end < today:
                kept.append(str(j.id))
            else:
                changes.update(length)
                if derived and (linked, end) != (j.linked_journey_date, j.end_date):
                    changes.update(linked_journey_date=linked, end_date=end)
                    redated.append(str(j.id))
        changes = {k: v for k, v in changes.items() if getattr(j, k) != v}
        if not changes:
            continue
        for k, v in changes.items():
            setattr(j, k, v)
        j.updated_at = func.now()  # so offline devices syncing by updated_at pick up the change
        updated.append(str(j.id))
    if updated or kept:
        audit(db, actor_id=p.id, action="train.journeys.sync", entity=train, division_id=train.division_id,
              changes={**settings, **length, **{k: v and v.isoformat() for k, v in times.items()}, "journeys_updated": updated, "journeys_redated": redated,
                       "journeys_kept_would_end_before_today": kept})


def _untouched_journeys(db: Session, train_id: uuid.UUID) -> list[Journey]:
    """The train's journeys that are not cancelled, not over, and have nothing recorded against their coaches
    yet (no inspection, feedback, complaint or coach-wise inventory). Their coach snapshot can still follow
    the master; once anything names a coach, the journey keeps the coaches it actually ran with."""
    used = [
        select(Inspection.journey_id),
        select(PassengerFeedback.journey_id),
        select(RailwayFeedback.journey_id).where(RailwayFeedback.coach_code.is_not(None)),
        select(Complaint.journey_id).where(Complaint.journey_id.is_not(None), Complaint.coach_code.is_not(None)),
        select(InventoryTransaction.journey_id).where(InventoryTransaction.coach_code.is_not(None)),
    ]
    stmt = (select(Journey).options(selectinload(Journey.coaches))
            .where(Journey.train_id == train_id, Journey.status != JourneyStatus.CANCELLED,
                   Journey.end_date >= today_ist(), *[Journey.id.not_in(q) for q in used]))
    return list(db.scalars(stmt))


def replace_coaches(db: Session, p: Principal, train_id: uuid.UUID, body: CoachesReplace) -> Train:
    """Replaces the train's coaches, and the coach snapshot of its journeys nothing has been recorded on yet
    (_untouched_journeys). Journeys with inspections, feedback or complaints keep their own snapshot."""
    train = get_train(db, p, train_id, "trains.manage")
    old = [(c.code, c.classification.value) for c in train.coaches]
    train.coaches.clear()
    journeys = _untouched_journeys(db, train.id)
    for j in journeys:
        j.coaches.clear()
    db.flush()
    train.coaches.extend(_coach_rows(body.coaches))
    for j in journeys:
        j.coaches.extend(JourneyCoach(code=c.code, classification=c.classification, position=i)
                         for i, c in enumerate(body.coaches, 1))
        j.updated_at = func.now()  # so offline devices syncing by updated_at pick up the new coaches
    audit(db, actor_id=p.id, action="train.coaches.replace", entity=train, division_id=train.division_id,
          changes={"from": old, "to": [(c.code, c.classification.value) for c in body.coaches],
                   "journeys_updated": [str(j.id) for j in journeys]})
    db.commit()
    db.refresh(train)
    return train


def list_trains(db: Session, p: Principal, params: PageParams, *, division_id: uuid.UUID | None, active: bool | None,
                q: str | None, updated_since=None) -> tuple[list[Train], int]:
    divisions = p.require_any_division("trains.read")
    if division_id is not None:
        divisions = [d for d in divisions if d == division_id]
    stmt = (select(Train).options(selectinload(Train.coaches), selectinload(Train.stops), selectinload(Train.return_train))
            .where(Train.division_id.in_(divisions)))
    if updated_since is None:
        stmt = stmt.where(Train.deleted_at.is_(None))  # a device syncing by updated_at still hears of it, inactive
    if active is not None:
        stmt = stmt.where(Train.is_active.is_(active))
    if q:
        stmt = stmt.where(Train.train_no.ilike(f"%{q}%") | Train.name.ilike(f"%{q}%"))
    if updated_since is not None:
        stmt = stmt.where(Train.updated_at > updated_since)
    return paginate(db, stmt.order_by(Train.train_no, Train.id), params)


def stage_closes_at(j: Journey, stage: dict) -> datetime | None:
    """When a stage stops being markable, as an aware datetime, or None when it has no deadline.

    The stage carries a clock and a day offset rather than a datetime (_closing_times), so the deadline is
    read against the day this journey's train leaves. A stage whose train had no timetable when the journey
    was planned, and every legacy stage, has none: it is never counted as missed, because nothing says the
    train has passed it.
    """
    return _journey_moment(j, stage.get("closes_time"), stage.get("closes_day"))


def _journey_moment(j: Journey, clock: str | None, day: int | None) -> datetime | None:
    """"HH:MM" on journey day `day` (1 = the day the train leaves), as an aware datetime."""
    if not clock or not day or j.journey_date is None:
        return None
    hh, mm = clock.split(":")
    return datetime.combine(j.journey_date + timedelta(days=int(day) - 1),
                            time(int(hh), int(mm)), tzinfo=IST)


def returns_close_going(policy) -> bool:
    """Does the way back close the way out (policy attendance_return_closes_going, on by default)? On: once the
    return train has left, or a return stage is taken, a going stage not taken is gone. Off: each leg keeps its
    own order and times, for a train whose return now leaves before the going one is done (a timetable change)."""
    return getattr(policy, "attendance_return_closes_going", True)


def leg_over(j: Journey, stage: dict, now: datetime | None = None) -> bool:
    """Has the return train left, for a going stage of a round trip (leg_ends_*)?"""
    ends = _journey_moment(j, stage.get("leg_ends_time"), stage.get("leg_ends_day"))
    return ends is not None and (now or utcnow()) > ends


def stage_missed(j: Journey, stage: dict, policy, now: datetime | None = None) -> bool:
    """Has the train left the last station this stage stays open at, with the division's grace on top?

    The grace is what keeps a late train from locking its staff out: Indian trains run behind often enough
    that a deadline read straight off the timetable would refuse attendances the staff could honestly still
    take. A division that wants the timetable taken literally sets the grace to 0.
    """
    # A going stage of a round trip is over once the return train has left: the train is on its way back. In
    # either lock mode -- otherwise a destination nobody marked would keep the whole way back locked. A division
    # can turn this off (attendance_return_closes_going): the two legs are then judged apart, so the way back
    # never waits for the way out (services/attendance.current_leg, closed_by_later).
    if returns_close_going(policy) and leg_over(j, stage, now):
        return True
    if getattr(policy, "attendance_lock_by", "timetable") == "position":
        return False                # the train's position decides (services/attendance.train_position)
    closes = stage_closes_at(j, stage)
    if closes is None:
        return False
    grace = getattr(policy, "attendance_missed_grace_hours", 6)
    return (now or utcnow()) > closes + timedelta(hours=grace)
