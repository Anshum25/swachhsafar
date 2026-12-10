"""Employee attendance (app/models/employee_attendance.py): work locations, who checks in where, and the check-in /
check-out of office staff. Online only: the server measures the distance from the location's point, so a check-in
needs a connection, and nothing is queued on the device.

Rights: `employee_attendance.submit` to check in and out (the Employee role); `.read` for everyone's records and the
report; `.locations.manage` for the locations and their employees. All three belong to the employee_attendance
module, so an office that has not bought it holds none of them (principal.permissions_in).
"""

import math
import uuid
from datetime import date, datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.errors import BusinessRuleViolation, Conflict, Forbidden, NotFound
from app.models import (
    Client,
    Division,
    EmployeeAttendance,
    MediaKind,
    RoleId,
    User,
    UserStatus,
    WorkLocation,
    WorkLocationEmployee,
)
from app.models.employee_attendance import OPEN_HOURS
from app.schemas.common import PageParams
from app.schemas.employee_attendance import CheckIn, CheckOut, EmployeesReplace, LocationIn, LocationUpdate
from app.security.principal import Principal
from app.services import media, security
from app.services.common import audit, commit_or_conflict, diff, flush_or_conflict, get_or_404
from app.services.policy import get_policy
from app.timeutil import today_ist, utcnow

MODULE = "employee_attendance"
SUBMIT, READ, MANAGE = f"{MODULE}.submit", f"{MODULE}.read", f"{MODULE}.locations.manage"


def distance_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance in metres."""
    r = 6_371_000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def client_has_module(db: Session, division_id: uuid.UUID) -> bool:
    """Whether the division's office has bought the module, whoever is asking (a Super Admin is not gated, but an
    Employee created in an office without the module could do nothing)."""
    modules = db.scalar(select(Client.enabled_modules).join(Division, Division.client_id == Client.id).where(Division.id == division_id))
    return MODULE in (modules or [])


# ---- work locations ------------------------------------------------------------------------------------------


def _employees(db: Session, location_ids: list[uuid.UUID]) -> dict[uuid.UUID, list[dict]]:
    out: dict[uuid.UUID, list[dict]] = {i: [] for i in location_ids}
    if not location_ids:
        return out
    rows = db.execute(
        select(WorkLocationEmployee.location_id, User.id, User.name, User.emp_id)
        .join(User, User.id == WorkLocationEmployee.user_id)
        .where(WorkLocationEmployee.location_id.in_(location_ids), User.status == UserStatus.ACTIVE)
        .order_by(User.name)
    ).all()
    for loc_id, uid, name, emp_id in rows:
        out[loc_id].append(dict(id=uid, name=name, emp_id=emp_id))
    return out


def _location_out(loc: WorkLocation, employees: list[dict]) -> dict:
    return dict(id=loc.id, division_id=loc.division_id, name=loc.name, address=loc.address, latitude=loc.latitude,
                longitude=loc.longitude, radius_m=loc.radius_m, active=loc.active, employees=employees)


def list_locations(db: Session, p: Principal, division_id: uuid.UUID | None) -> list[dict]:
    divisions = p.require_any_division(MANAGE, READ)
    if division_id is not None:
        if division_id not in divisions:
            p.require(READ, division_id)
        divisions = [division_id]
    locs = list(db.scalars(select(WorkLocation).where(WorkLocation.division_id.in_(divisions))
                           .order_by(WorkLocation.active.desc(), WorkLocation.name)))
    people = _employees(db, [loc.id for loc in locs])
    return [_location_out(loc, people[loc.id]) for loc in locs]


def _manageable(db: Session, p: Principal, location_id: uuid.UUID) -> WorkLocation:
    loc = get_or_404(db, WorkLocation, location_id, "Work location")
    p.require(MANAGE, loc.division_id)
    return loc


def create_location(db: Session, p: Principal, body: LocationIn) -> dict:
    p.require(MANAGE, body.division_id)
    division = get_or_404(db, Division, body.division_id, "Division")
    if not division.is_active:
        raise BusinessRuleViolation("Division is inactive")
    loc = WorkLocation(**body.model_dump(), created_by_id=p.id, updated_by_id=p.id)
    db.add(loc)
    flush_or_conflict(db, "A work location with this name already exists at this station", code="location_exists")
    audit(db, actor_id=p.id, action="work_location.create", entity=loc, division_id=loc.division_id, changes=body.model_dump())
    db.commit()
    return _location_out(loc, [])


def update_location(db: Session, p: Principal, location_id: uuid.UUID, body: LocationUpdate) -> dict:
    loc = _manageable(db, p, location_id)
    updates = body.model_dump(exclude_unset=True)
    for field in ("name", "latitude", "longitude", "radius_m", "active"):
        if field in updates and updates[field] is None:
            raise BusinessRuleViolation(f"{field} cannot be empty")
    changes = diff(loc, updates)
    for k, v in updates.items():
        setattr(loc, k, v)
    loc.updated_by_id = p.id
    if changes:
        audit(db, actor_id=p.id, action="work_location.update", entity=loc, division_id=loc.division_id, changes=changes)
    commit_or_conflict(db, "A work location with this name already exists at this station", code="location_exists")
    return _location_out(loc, _employees(db, [loc.id])[loc.id])


def replace_employees(db: Session, p: Principal, location_id: uuid.UUID, body: EmployeesReplace) -> dict:
    """Who may check in at the location: active users with the Employee role at the location's station."""
    loc = _manageable(db, p, location_id)
    wanted = set(body.user_ids)
    if wanted:
        users = db.execute(select(User.id, User.role_id, User.division_id, User.status).where(User.id.in_(wanted))).all()
        found = {u.id for u in users}
        if found != wanted:
            raise BusinessRuleViolation("Some of these users were not found", code="user_not_found")
        wrong = [u for u in users if u.role_id != RoleId.EMPLOYEE or u.division_id != loc.division_id or u.status != UserStatus.ACTIVE]
        if wrong:
            raise BusinessRuleViolation("Only active Employees of this station can be given this location", code="not_employee")
    current = set(db.scalars(select(WorkLocationEmployee.user_id).where(WorkLocationEmployee.location_id == loc.id)))
    for uid in current - wanted:
        db.delete(db.get(WorkLocationEmployee, (loc.id, uid)))
    for uid in wanted - current:
        db.add(WorkLocationEmployee(location_id=loc.id, user_id=uid, assigned_by_id=p.id))
    if current != wanted:
        audit(db, actor_id=p.id, action="work_location.employees", entity=loc, division_id=loc.division_id,
              changes={"added": sorted(map(str, wanted - current)), "removed": sorted(map(str, current - wanted))})
    db.commit()
    return _location_out(loc, _employees(db, [loc.id])[loc.id])


# ---- check-in / check-out ------------------------------------------------------------------------------------


def _status(rec: EmployeeAttendance, now: datetime) -> str:
    if rec.check_out_at is not None:
        return "done"
    return "checked_in" if now - rec.check_in_at <= timedelta(hours=OPEN_HOURS) else "missed_check_out"


def _record_out(rec: EmployeeAttendance, user: User, loc: WorkLocation, now: datetime) -> dict:
    minutes = int((rec.check_out_at - rec.check_in_at).total_seconds() // 60) if rec.check_out_at else None
    return dict(
        id=rec.id, division_id=rec.division_id, user_id=rec.user_id, user_name=user.name, emp_id=user.emp_id,
        location_id=rec.location_id, location_name=loc.name, work_date=rec.work_date, status=_status(rec, now),
        check_in_at=rec.check_in_at, check_in_distance_m=round(rec.check_in_distance_m, 1),
        check_in_location_name=rec.check_in_location_name, check_in_photo_media_id=rec.check_in_photo_media_id,
        check_in_flags=rec.check_in_flags, check_out_at=rec.check_out_at,
        check_out_distance_m=round(rec.check_out_distance_m, 1) if rec.check_out_distance_m is not None else None,
        check_out_location_name=rec.check_out_location_name, check_out_photo_media_id=rec.check_out_photo_media_id,
        check_out_flags=rec.check_out_flags, minutes=minutes,
    )


def _assigned(db: Session, user_id: uuid.UUID) -> list[WorkLocation]:
    return list(db.scalars(
        select(WorkLocation).join(WorkLocationEmployee, WorkLocationEmployee.location_id == WorkLocation.id)
        .where(WorkLocationEmployee.user_id == user_id, WorkLocation.active.is_(True)).order_by(WorkLocation.name)))


def _latest(db: Session, user_id: uuid.UUID) -> EmployeeAttendance | None:
    return db.scalar(select(EmployeeAttendance).where(EmployeeAttendance.user_id == user_id)
                     .order_by(EmployeeAttendance.check_in_at.desc()).limit(1))


def _out(db: Session, rec: EmployeeAttendance | None, now: datetime) -> dict | None:
    if rec is None:
        return None
    return _record_out(rec, db.get(User, rec.user_id), db.get(WorkLocation, rec.location_id), now)


def my_day(db: Session, p: Principal) -> dict:
    p.require(SUBMIT, p.user.division_id)
    now = utcnow()
    today = today_ist(now)
    locs = _assigned(db, p.id)
    latest = _latest(db, p.id)
    open_rec = latest if latest is not None and _status(latest, now) == "checked_in" else None
    today_rec = db.scalar(select(EmployeeAttendance).where(EmployeeAttendance.user_id == p.id, EmployeeAttendance.work_date == today))
    return dict(today=today, server_time=now, locations=[_location_out(loc, []) for loc in locs],
                open=_out(db, open_rec, now), today_record=_out(db, today_rec, now),
                can_check_in=bool(locs) and open_rec is None and today_rec is None)


def _outside(loc: WorkLocation, distance: float) -> BusinessRuleViolation:
    return BusinessRuleViolation(
        f"You are {round(distance)} m from {loc.name}. Check-in and check-out work within {loc.radius_m} m of it.",
        code="outside_area", details={"location_id": str(loc.id), "location_name": loc.name,
                                      "distance_m": round(distance), "radius_m": loc.radius_m})


def check_in(db: Session, p: Principal, body: CheckIn) -> dict:
    division_id = p.user.division_id
    p.require(SUBMIT, division_id)
    now = utcnow()
    existing = db.get(EmployeeAttendance, body.id)
    if existing is not None:  # the same check-in sent again (a retry after a lost answer)
        if existing.user_id != p.id or existing.check_in_photo_media_id != body.photo_media_id:
            raise Conflict("This record id is already used", code="duplicate")
        return _out(db, existing, now)
    latest = _latest(db, p.id)
    if latest is not None and _status(latest, now) == "checked_in":
        raise Conflict("You are already checked in. Check out first.", code="already_checked_in")
    today = today_ist(now)
    if db.scalar(select(EmployeeAttendance.id).where(EmployeeAttendance.user_id == p.id, EmployeeAttendance.work_date == today)):
        raise Conflict("You have already checked in today.", code="already_done")
    locs = _assigned(db, p.id)
    if not locs:
        raise BusinessRuleViolation("No work location is set for you. Ask your manager to add you to one.", code="no_work_location")
    loc, dist = min(((loc, distance_m(body.latitude, body.longitude, loc.latitude, loc.longitude)) for loc in locs),
                    key=lambda x: x[1] - x[0].radius_m)
    if dist > loc.radius_m:
        raise _outside(loc, dist)
    evidence = security.check_capture(db, p, get_policy(db, division_id), body, kind="employee_attendance")
    photo = media.claim(db, body.photo_media_id, MediaKind.EMPLOYEE_PHOTO, division_id, p.id, required=True, label="Check-in photo")
    rec = EmployeeAttendance(
        id=body.id, division_id=division_id, user_id=p.id, location_id=loc.id, work_date=today, device_id=p.device_id,
        check_in_at=now, check_in_device_at=body.device_timestamp, check_in_latitude=body.latitude,
        check_in_longitude=body.longitude, check_in_accuracy_m=body.gps_accuracy_m, check_in_location_name=body.location_name,
        check_in_distance_m=dist, check_in_photo_media_id=photo, check_in_security=evidence["security"],
        check_in_flags=evidence["risk_flags"])
    db.add(rec)
    commit_or_conflict(db, "You have already checked in today.", code="already_done")
    return _out(db, rec, now)


def check_out(db: Session, p: Principal, body: CheckOut) -> dict:
    rec = db.get(EmployeeAttendance, body.id)
    if rec is None or rec.user_id != p.id:
        raise NotFound("Check-in not found")
    p.require(SUBMIT, rec.division_id)
    now = utcnow()
    if rec.check_out_at is not None:
        if rec.check_out_photo_media_id == body.photo_media_id:  # the same check-out sent again
            return _out(db, rec, now)
        raise Conflict("You have already checked out.", code="already_checked_out")
    if _status(rec, now) != "checked_in":
        raise BusinessRuleViolation(f"This check-in is more than {OPEN_HOURS} hours old and can no longer be checked out.",
                                    code="check_out_closed")
    loc = db.get(WorkLocation, rec.location_id)
    dist = distance_m(body.latitude, body.longitude, loc.latitude, loc.longitude)
    if dist > loc.radius_m:
        raise _outside(loc, dist)
    evidence = security.check_capture(db, p, get_policy(db, rec.division_id), body, kind="employee_attendance")
    rec.check_out_photo_media_id = media.claim(db, body.photo_media_id, MediaKind.EMPLOYEE_PHOTO, rec.division_id, p.id,
                                               required=True, label="Check-out photo")
    rec.check_out_at = now
    rec.check_out_device_at = body.device_timestamp
    rec.check_out_latitude, rec.check_out_longitude = body.latitude, body.longitude
    rec.check_out_accuracy_m = body.gps_accuracy_m
    rec.check_out_location_name = body.location_name
    rec.check_out_distance_m = dist
    rec.check_out_security, rec.check_out_flags = evidence["security"], evidence["risk_flags"]
    commit_or_conflict(db, "This photo is already used", code="duplicate")
    return _out(db, rec, now)


# ---- records and report --------------------------------------------------------------------------------------


def records(db: Session, p: Principal, params: PageParams, *, mine: bool, division_id: uuid.UUID | None = None,
            user_id: uuid.UUID | None = None, location_id: uuid.UUID | None = None, date_from: date | None = None,
            date_to: date | None = None) -> tuple[list[dict], int]:
    """Newest day first. `mine`: the caller's own records (Records tab); otherwise everyone's in the divisions the
    caller may read (the report)."""
    stmt = (select(EmployeeAttendance, User, WorkLocation)
            .join(User, User.id == EmployeeAttendance.user_id)
            .join(WorkLocation, WorkLocation.id == EmployeeAttendance.location_id))
    if mine:
        p.require_any_division(SUBMIT)
        stmt = stmt.where(EmployeeAttendance.user_id == p.id)
    else:
        divisions = p.require_any_division(READ)
        if division_id is not None:
            if division_id not in divisions:
                raise Forbidden(f"Missing permission {READ}", code="permission_denied")
            divisions = [division_id]
        stmt = stmt.where(EmployeeAttendance.division_id.in_(divisions))
        if user_id is not None:
            stmt = stmt.where(EmployeeAttendance.user_id == user_id)
    if location_id is not None:
        stmt = stmt.where(EmployeeAttendance.location_id == location_id)
    if date_from is not None:
        stmt = stmt.where(EmployeeAttendance.work_date >= date_from)
    if date_to is not None:
        stmt = stmt.where(EmployeeAttendance.work_date <= date_to)
    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = db.execute(stmt.order_by(EmployeeAttendance.work_date.desc(), User.name, EmployeeAttendance.check_in_at)
                      .limit(params.page_size).offset(params.offset)).all()
    now = utcnow()
    return [_record_out(rec, user, loc, now) for rec, user, loc in rows], total
