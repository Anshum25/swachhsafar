import secrets
import uuid
from dataclasses import dataclass

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session, selectinload

from app.errors import BusinessRuleViolation, Conflict, Forbidden, NotFound
from app.models import ChargeMap, Client, Division, DivisionKind, EmployeeKyc, Permission, Role, RoleId, RolePermission, User, UserDivision, UserStatus
from app.schemas.common import PageParams
from app.schemas.org import ChargeMapCreate, DivisionCreate, DivisionUpdate, GrantIn, GrantsBulkIn, KycIn, ProfileIn, UserCreate, UserDivisionsIn, UsersMoveIn, UserUpdate
from app.security.catalog import CHARGE_ELIGIBLE_ROLES, MAX_USER_DIVISIONS
from app.security.principal import Principal
from app.services import usernames
from app.services.common import audit, commit_or_conflict, diff, flush_or_conflict, get_or_404, paginate
from app.timeutil import utcnow

# ---- divisions ---------------------------------------------------------------------------------------------


def create_division(db: Session, p: Principal, body: DivisionCreate) -> Division:
    if not p.is_super_admin:
        raise Forbidden("Only Super Admin can create divisions", code="permission_denied")
    get_or_404(db, Client, body.client_id, "Client")
    division = Division(code=body.code, name=body.name, client_id=body.client_id, kind=body.kind)
    db.add(division)
    flush_or_conflict(db, "Division code already exists")
    audit(db, actor_id=p.id, action="division.create", entity=division, division_id=division.id, changes=body.model_dump())
    commit_or_conflict(db, "Division code already exists")
    return division


def update_division(db: Session, p: Principal, division_id: uuid.UUID, body: DivisionUpdate) -> Division:
    division = get_or_404(db, Division, division_id, "Division")
    if division.deleted_at is not None:
        raise NotFound("Division not found")
    p.require("divisions.manage", division_id)
    updates = body.model_dump(exclude_unset=True)
    # Switching a station off (no new journeys, users or trains) or back on is the Super Admin's, like creating
    # one; an office's Admin may still rename theirs.
    if "is_active" in updates and updates["is_active"] != division.is_active and not p.is_super_admin:
        raise Forbidden("Only the Super Admin can deactivate or reactivate a station", code="permission_denied")
    audit(db, actor_id=p.id, action="division.update", entity=division, division_id=division_id, changes=diff(division, updates))
    for k, v in updates.items():
        setattr(division, k, v)
    db.commit()
    return division


def list_divisions(db: Session, p: Principal) -> list[Division]:
    return list(db.scalars(select(Division).where(Division.id.in_(p.scope_divisions()), Division.deleted_at.is_(None))
                           .order_by(Division.name)))


def delete_division(db: Session, p: Principal, division_id: uuid.UUID) -> dict:
    """The Super Admin deletes a station: it leaves every list, picker and scope, and its code and railway station
    are freed so it can be set up again. Its records stay (they keep division_id). Refused while employees still
    have it as their home station (move them first) or a journey there is running. Journeys starting after today
    are cancelled and refunded, its trains deleted, and further-station assignments and charges there ended."""
    from app.models import Journey, JourneyStatus, Train
    from app.services.clients import refund_journey
    from app.timeutil import today_ist

    if not p.is_super_admin:
        raise Forbidden("Only the Super Admin can delete a station", code="permission_denied")
    division = get_or_404(db, Division, division_id, "Division")
    if division.deleted_at is not None:
        raise NotFound("Division not found")
    home = db.scalar(select(func.count()).select_from(User).where(User.division_id == division.id,
                                                                  User.status != UserStatus.DELETED)) or 0
    if home:
        raise BusinessRuleViolation(
            f"{home} employee{'s have' if home > 1 else ' has'} {division.name} as home station: move them to another "
            f"station (Users -> Move to another station) or delete them first", code="division_has_users",
            details={"users": home})
    today = today_ist()
    live = (Journey.division_id == division.id, Journey.status != JourneyStatus.CANCELLED)
    running = db.scalar(select(func.count()).select_from(Journey).where(
        *live, Journey.journey_date <= today, Journey.end_date >= today)) or 0
    if running:
        raise BusinessRuleViolation(
            f"{running} journey{'s are' if running > 1 else ' is'} running at {division.name}: wait until "
            f"{'they end' if running > 1 else 'it ends'} or cancel {'them' if running > 1 else 'it'} first",
            code="division_has_open_work", details={"journeys": running})
    reason = f"Station {division.name} deleted"
    coming = db.scalars(select(Journey).where(*live, Journey.journey_date > today)).all()
    for j in coming:
        j.status, j.cancelled_at, j.cancelled_by_id, j.cancel_reason = JourneyStatus.CANCELLED, utcnow(), p.id, reason
        refunded = refund_journey(db, j.division_id, j.id, note=f"Journey cancelled: {reason}")
        audit(db, actor_id=p.id, action="journey.cancel", entity=j, division_id=j.division_id,
              changes={"reason": reason, "credits_refunded": refunded})
    now = utcnow()
    trains = db.scalars(select(Train).where(Train.division_id == division.id, Train.deleted_at.is_(None))).all()
    for t in trains:
        t.deleted_at, t.is_active, t.auto_journeys = now, False, False
    for r in db.scalars(select(UserDivision).where(UserDivision.division_id == division.id, UserDivision.is_active.is_(True))):
        r.is_active = False
    for c in db.scalars(select(ChargeMap).where(ChargeMap.division_id == division.id, ChargeMap.is_active.is_(True))):
        c.is_active = False
    before = {"code": division.code, "station_code": division.station_code}
    division.deleted_at, division.is_active, division.station_code = now, False, None
    division.code = f"DEL_{division.id.hex[:12]}"  # 16 characters: the code may be used again
    out = {"journeys_cancelled": len(coming), "trains_deleted": len(trains)}
    audit(db, actor_id=p.id, action="division.delete", entity=division, division_id=division.id, changes={**before, **out})
    commit_or_conflict(db, "Could not delete the station")
    return out


# ---- permissions -------------------------------------------------------------------------------------------


def _require_grant_scope(db: Session, p: Principal, client_id: uuid.UUID | None, division_id: uuid.UUID | None,
                         division_kind: DivisionKind | None = None) -> None:
    """Role rights are the Super Admin's alone, at every scope: global, one office, every headquarters or
    station of an office, one division. An office's Admin or a Manager holding permissions.manage still
    cannot change them (or see them: list_grants)."""
    if client_id is not None and division_id is not None:
        raise BusinessRuleViolation("A grant is for one office or one division, not both")
    if division_kind is not None and client_id is None:
        raise BusinessRuleViolation("Every headquarters or station of which office? Give client_id with division_kind")
    _require_super_admin(p)
    if client_id is not None and db.get(Client, client_id) is None:
        raise NotFound("Client not found")


def _require_super_admin(p: Principal) -> None:
    if not p.is_super_admin:
        raise Forbidden("Only the Super Admin decides role rights", code="permission_denied")


def _scope_filter(client_id: uuid.UUID | None, division_id: uuid.UUID | None,
                  division_kind: DivisionKind | None = None):
    def eq(column, value):
        return column.is_(None) if value is None else column == value

    return and_(eq(RolePermission.client_id, client_id), eq(RolePermission.division_kind, division_kind),
                eq(RolePermission.division_id, division_id))


def upsert_grant(db: Session, p: Principal, body: GrantIn) -> RolePermission:
    _require_grant_scope(db, p, body.client_id, body.division_id, body.division_kind)
    if body.role_id == RoleId.SUPER_ADMIN:
        raise BusinessRuleViolation("Super Admin grants are fixed")
    if db.get(Permission, body.permission_code) is None:
        raise NotFound("Unknown permission")
    row = db.scalar(select(RolePermission).where(
        RolePermission.role_id == body.role_id,
        RolePermission.permission_code == body.permission_code,
        _scope_filter(body.client_id, body.division_id, body.division_kind),
    ))
    if row is None:
        row = RolePermission(**body.model_dump())
        db.add(row)
    else:
        row.effect = body.effect
    db.flush()
    audit(db, actor_id=p.id, action="permission.grant", entity=row, division_id=body.division_id, changes=body.model_dump())
    db.commit()
    return row


def set_grants(db: Session, p: Principal, body: GrantsBulkIn) -> int:
    """Writes or clears several rules of one office or one division in one transaction. Returns how many changed."""
    if body.client_id is None and body.division_id is None:
        raise BusinessRuleViolation("Choose the office or the station these rights are for")
    _require_grant_scope(db, p, body.client_id, body.division_id)
    if body.division_id is not None:
        get_or_404(db, Division, body.division_id, "Division")
    if any(c.role_id == RoleId.SUPER_ADMIN for c in body.changes):
        raise BusinessRuleViolation("Super Admin grants are fixed")
    codes = {c.permission_code for c in body.changes}
    if codes - set(db.scalars(select(Permission.code).where(Permission.code.in_(codes)))):
        raise NotFound("Unknown permission")
    wanted = {(c.role_id, c.permission_code): c.effect for c in body.changes}
    rows = {(r.role_id, r.permission_code): r for r in db.scalars(select(RolePermission).where(
        RolePermission.permission_code.in_(codes), _scope_filter(body.client_id, body.division_id)))}
    changed = []
    for key, effect in wanted.items():
        row = rows.get(key)
        before = row.effect if row else None
        if before == effect:
            continue
        if effect is None:
            db.delete(row)
        elif row is None:
            db.add(RolePermission(role_id=key[0], permission_code=key[1], client_id=body.client_id,
                                  division_id=body.division_id, effect=effect))
        else:
            row.effect = effect
        changed.append({"role_id": key[0], "permission_code": key[1], "from": before, "to": effect})
    if changed:
        target = db.get(Division, body.division_id) if body.division_id else db.get(Client, body.client_id)
        audit(db, actor_id=p.id, action="permission.grant.bulk", entity=target, division_id=body.division_id,
              changes={"rules": changed})
    db.commit()
    return len(changed)


def delete_grant(db: Session, p: Principal, grant_id: uuid.UUID) -> None:
    row = get_or_404(db, RolePermission, grant_id, "Grant")
    _require_grant_scope(db, p, row.client_id, row.division_id, row.division_kind)
    audit(db, actor_id=p.id, action="permission.revoke_override", entity=row, division_id=row.division_id,
          changes={"role_id": row.role_id, "permission_code": row.permission_code, "effect": row.effect})
    db.delete(row)
    db.commit()


def list_grants(db: Session, p: Principal, division_id: uuid.UUID | None,
                client_id: uuid.UUID | None = None) -> list[RolePermission]:
    """Global rows (neither given), one division's (division_id), or every row of one office (client_id): its
    office-wide rows and its headquarters/station rows, told apart by division_kind."""
    if client_id is not None and division_id is not None:
        raise BusinessRuleViolation("Ask for one office or one division, not both")
    _require_super_admin(p)
    if client_id is not None:
        stmt = select(RolePermission).where(RolePermission.client_id == client_id)
    else:
        stmt = select(RolePermission).where(_scope_filter(None, division_id))
    return list(db.scalars(stmt.order_by(RolePermission.role_id, RolePermission.permission_code)))


# ---- users -------------------------------------------------------------------------------------------------


def _assert_manageable(p: Principal, user: User) -> None:
    p.require("users.manage", user.division_id)
    if not p.can_manage_role(user.role_id):
        raise Forbidden("You cannot manage users of this role", code="hierarchy_forbidden")


def _visible(p: Principal, user: User, permission: str = "users.read") -> bool:
    if user.id == p.id:
        return True
    return p.has(permission, user.division_id) and p.can_manage_role(user.role_id)


def _validate_role_division(db: Session, p: Principal, role_id: int, division_id: uuid.UUID) -> None:
    division = get_or_404(db, Division, division_id, "Division")
    if not division.is_active:
        raise BusinessRuleViolation("Division is inactive")
    p.require("users.manage", division_id)
    if not p.can_manage_role(role_id):
        raise Forbidden("You cannot assign this role", code="hierarchy_forbidden")
    if role_id == RoleId.EMPLOYEE:
        from app.services.employee_attendance import client_has_module

        if not client_has_module(db, division_id):
            raise BusinessRuleViolation("This office has not bought Employee attendance, so it has no Employees.",
                                        code="module_disabled", details={"module": "employee_attendance"})


@dataclass(frozen=True)
class SignInResult:
    password: str | None  # only when this call generated it: never a password the administrator chose
    created: bool = True


def _new_password() -> str:
    """Long enough to be safe, short enough to read out over a phone; always has a letter and a digit."""
    while True:
        candidate = secrets.token_urlsafe(9)
        if any(c.isalpha() for c in candidate) and any(c.isdigit() for c in candidate):
            return candidate


def _set_signin(db: Session, p: Principal, user: User, password: str | None) -> SignInResult:
    """Gives `user` a password sign-in (hash in user_credentials). Without this an employee exists but cannot
    sign in with a password, which nobody discovers until they try."""
    from app.services.auth import set_password  # late import: auth imports this package's siblings

    chosen = password or _new_password()
    set_password(db, user, chosen, source="admin")
    audit(db, actor_id=p.id, action="user.signin.create", entity=user, division_id=user.division_id,
          changes={"password": "generated" if password is None else "set by administrator"})
    return SignInResult(password=None if password else chosen)


def _open_work_in(db: Session, user: User, division_id: uuid.UUID) -> int:
    """Journeys of that station not yet over that the employee supervises or is allocated to."""
    from app.models import Journey, JourneyStatus, StaffAllocation
    from app.timeutil import today_ist

    allocated = select(StaffAllocation.journey_id).where(StaffAllocation.user_id == user.id, StaffAllocation.removed_at.is_(None))
    return db.scalar(select(func.count()).select_from(Journey).where(
        Journey.division_id == division_id, Journey.status == JourneyStatus.PLANNED, Journey.end_date >= today_ist(),
        or_(Journey.supervisor_id == user.id, Journey.id.in_(allocated)))) or 0


def _set_divisions(db: Session, p: Principal, user: User, wanted: list[uuid.UUID], *, allow_open_work: bool = False) -> None:
    """Makes the employee's stations exactly `wanted` (the home station is always kept). Stations the caller
    cannot manage users in are neither added nor removed by them. Every station must be of the home station's
    office. Removing one with open journeys of the employee is refused (unless allow_open_work); removed rows are
    deactivated, never deleted, and records made there keep their division_id. Audited with before and after.
    A Division Manager is the exception: they may oversee stations of several offices."""
    home = get_or_404(db, Division, user.division_id, "Division")
    rows = {r.division_id: r for r in db.scalars(select(UserDivision).where(UserDivision.user_id == user.id))}
    before = sorted(str(d) for d, r in rows.items() if r.is_active and d != user.division_id)
    manageable = lambda d: p.has("users.manage", d)  # noqa: E731
    target = {d for d in wanted if d != user.division_id}
    for d in target - {d for d, r in rows.items() if r.is_active}:
        div = db.get(Division, d)
        if div is None or not div.is_active:
            raise BusinessRuleViolation("A chosen station does not exist or is inactive", details={"division_id": str(d)})
        if div.client_id != home.client_id and user.role_id != RoleId.DIVISION_MANAGER:
            raise BusinessRuleViolation("Only a Division Manager can work at stations of another office", code="cross_office",
                                        details={"division_id": str(d)})
        if not manageable(d):
            raise Forbidden("You cannot assign a station you do not manage", code="division_forbidden")
    # What the caller cannot manage stays exactly as it was.
    keep = {d for d, r in rows.items() if r.is_active and d != user.division_id and not manageable(d)}
    target |= keep
    if len(target) > MAX_USER_DIVISIONS:
        raise BusinessRuleViolation(f"At most {MAX_USER_DIVISIONS} stations besides the home one", code="too_many_divisions")
    for d, r in rows.items():
        if r.is_active and d not in target:
            if not allow_open_work and d != user.division_id and (busy := _open_work_in(db, user, d)):
                name = db.get(Division, d).name
                raise BusinessRuleViolation(
                    f"{user.name} has {busy} open journey{'s' if busy > 1 else ''} at {name}: finish or reassign "
                    f"{'them' if busy > 1 else 'it'} before removing the station", code="division_has_open_work",
                    details={"division_id": str(d), "open_journeys": busy})
            r.is_active = False
    for d in target:
        if d in rows:
            if not rows[d].is_active:
                rows[d].is_active, rows[d].assigned_by_id = True, p.id
        else:
            db.add(UserDivision(user_id=user.id, division_id=d, is_active=True, assigned_by_id=p.id))
    db.flush()
    db.expire(user, ["assignments"])
    after = sorted(str(d) for d in target)
    if after != before:
        audit(db, actor_id=p.id, action="user.divisions.update", entity=user, division_id=user.division_id,
              changes={"from": before, "to": after})


def set_user_divisions(db: Session, p: Principal, user_id: uuid.UUID, body: UserDivisionsIn) -> User:
    user = get_or_404(db, User, user_id, "User")
    if user.status == UserStatus.DELETED:
        raise NotFound("User not found")
    _assert_manageable(p, user)
    _set_divisions(db, p, user, body.division_ids)
    db.commit()
    return user


def _face_follows_home(db: Session, user: User) -> None:
    """A registered face is sent to devices by the station stored on it (services/faces.profiles_for_device)."""
    from app.models import FaceEnrollment

    if (face := db.get(FaceEnrollment, user.id)) is not None:
        face.division_id = user.division_id


def _move_problem(db: Session, p: Principal, user: User, home: Division, wanted: set[uuid.UUID],
                  allow_open_work: bool) -> tuple[str, str] | None:
    """Why this employee cannot be moved, as (code, message)."""
    if not (p.has("users.manage", user.division_id) and p.can_manage_role(user.role_id)):
        return "not_manageable", "You cannot manage this employee"
    leaving = [db.get(Division, d) for d in user.division_ids if d not in wanted]
    # A station the caller does not manage is left as it was, which cannot be done across offices.
    if any(d.client_id != home.client_id and not p.has("users.manage", d.id) for d in leaving):
        return "not_manageable", "Also works at a station you do not manage"
    if allow_open_work:
        return None
    busy = [(d.name, n) for d in leaving if (n := _open_work_in(db, user, d.id))]
    if busy:
        return "open_work", "Open journeys: " + ", ".join(f"{n} at {name}" for name, n in busy)
    return None


def move_users(db: Session, p: Principal, body: UsersMoveIn) -> int:
    """Overwrites the stations (and so the office) of several employees with the same ones: all of them or, when one
    cannot be moved, none, with every reason listed. Returns how many changed."""
    home = get_or_404(db, Division, body.home_division_id, "Division")
    wanted = {home.id, *body.division_ids}
    stations = list(db.scalars(select(Division).where(Division.id.in_(wanted), Division.is_active.is_(True))))
    if len(stations) != len(wanted):
        raise BusinessRuleViolation("A chosen station does not exist or is inactive")
    if any(d.client_id != home.client_id for d in stations):
        raise BusinessRuleViolation("Choose stations of one office", code="cross_office")
    for d in stations:
        p.require("users.manage", d.id)
    ids = set(body.user_ids)
    users = list(db.scalars(select(User).where(User.id.in_(ids), User.status != UserStatus.DELETED).order_by(User.name, User.id)))
    if len(users) != len(ids):
        raise NotFound("Some of the chosen users no longer exist. Reload the list and choose again")
    problems = [{"user_id": str(u.id), "name": u.name, "code": why[0], "message": why[1]}
                for u in users if (why := _move_problem(db, p, u, home, wanted, body.allow_open_work))]
    if problems:
        raise BusinessRuleViolation(f"Nobody was moved: {len(problems)} of {len(users)} cannot be moved as they are",
                                    code="users_not_moved", details={"problems": problems})
    moved = 0
    for user in users:
        before = (user.division_id, set(user.division_ids))
        if user.division_id != home.id:
            updates = {"division_id": home.id}
            audit(db, actor_id=p.id, action="user.update", entity=user, division_id=user.division_id, changes=diff(user, updates))
            user.division_id = home.id
            _face_follows_home(db, user)
        _set_divisions(db, p, user, list(wanted), allow_open_work=True)  # open work was checked above
        moved += before != (user.division_id, set(user.division_ids))
    commit_or_conflict(db, "Could not move these users")
    return moved


def create_user(db: Session, p: Principal, body: UserCreate) -> tuple[User, SignInResult | None]:
    _validate_role_division(db, p, body.role_id, body.division_id)
    data = body.model_dump()
    password = data.pop("password")
    division_ids = data.pop("division_ids")
    if data["email"]:
        data["email"] = data["email"].lower()
    usernames.require_emp_id_free(db, data["emp_id"])
    chosen_username = data["username"] is not None
    if chosen_username:
        usernames.require_free(db, data["username"])
    else:
        data["username"] = usernames.from_mobile(db, data["mobile"])
    user = User(**data, created_by_id=p.id, status=UserStatus.ACTIVE)
    db.add(user)
    flush_or_conflict(db, "Employee ID, username, email or mobile already in use")
    audit(db, actor_id=p.id, action="user.create", entity=user, division_id=user.division_id, changes=data)
    if division_ids:
        _set_divisions(db, p, user, division_ids)
    # An employee with a username, an e-mail or a chosen password gets their sign-in with the record: the administrator
    # does nothing else, and nobody discovers days later that the account was never usable.
    signin = _set_signin(db, p, user, password) if (chosen_username or user.email or password) else None
    commit_or_conflict(db, "Employee ID, username, email or mobile already in use")
    return user, signin


def create_signin(db: Session, p: Principal, user_id: uuid.UUID, password: str | None) -> tuple[User, SignInResult]:
    """Password sign-in for an employee who has none."""
    user = get_or_404(db, User, user_id, "User")
    if user.status == UserStatus.DELETED:
        raise NotFound("User not found")
    _assert_manageable(p, user)
    if user.password_set:
        raise BusinessRuleViolation("This employee can already sign in")
    signin = _set_signin(db, p, user, password)
    commit_or_conflict(db, "Could not create the sign-in")
    return user, signin


def update_user(db: Session, p: Principal, user_id: uuid.UUID, body: UserUpdate) -> User:
    user = get_or_404(db, User, user_id, "User")
    if user.status == UserStatus.DELETED:
        raise NotFound("User not found")
    _assert_manageable(p, user)
    updates = body.model_dump(exclude_unset=True)
    division_ids = updates.pop("division_ids", None)
    if "emp_id" in updates:
        # Corrected by an administrator (a typo, a new staff number). Audited like every field; records keep user_id.
        emp_id = (updates.pop("emp_id") or "").strip()
        if emp_id and emp_id != user.emp_id:
            usernames.require_emp_id_free(db, emp_id, user_id=user.id)
            updates["emp_id"] = emp_id
    if "email" in updates and updates["email"]:
        updates["email"] = updates["email"].lower()
    if updates.get("username"):
        usernames.require_free(db, updates["username"], user_id=user.id)
    elif "username" not in updates and user.username is None and updates.get("mobile"):
        updates["username"] = usernames.from_mobile(db, updates["mobile"], user_id=user.id)
    new_role = updates.get("role_id", user.role_id)
    new_div = updates.get("division_id", user.division_id)
    if new_role != user.role_id or new_div != user.division_id:
        _validate_role_division(db, p, new_role, new_div)
    audit(db, actor_id=p.id, action="user.update", entity=user, division_id=user.division_id, changes=diff(user, updates))
    for k, v in updates.items():
        setattr(user, k, v)
    if "division_id" in updates:
        _face_follows_home(db, user)
    if division_ids is not None:
        _set_divisions(db, p, user, division_ids)
    elif ("division_id" in updates or "role_id" in updates) and user.role_id != RoleId.DIVISION_MANAGER:
        # A new home station is no longer an "other" station; nor may the others stay in a different office (only
        # a Division Manager works across offices, so one who is no longer one keeps only their home office's).
        office = select(Division.id).where(
            Division.client_id == select(Division.client_id).where(Division.id == user.division_id).scalar_subquery())
        same_office = set(db.scalars(office))
        _set_divisions(db, p, user, [d for d in user.division_ids if d in same_office])
    commit_or_conflict(db, "Employee ID, username, email or mobile already in use")
    return user


def reset_password(db: Session, p: Principal, user_id: uuid.UUID, new_password: str) -> int:
    """An administrator sets another employee's password (hashed by auth.set_password, the only password store).
    Every session of that employee is ended, so whoever held the old password is signed out everywhere.
    Returns how many sessions were ended. The password itself is never audited or returned."""
    from app.models import AuthSession
    from app.services.auth import set_password  # late import, as in _set_signin

    user = get_or_404(db, User, user_id, "User")
    if user.status == UserStatus.DELETED:
        raise NotFound("User not found")
    if user.id == p.id:
        raise BusinessRuleViolation("Change your own password from your profile.", code="own_password")
    _assert_manageable(p, user)
    now = utcnow()
    set_password(db, user, new_password, source="admin", now=now)
    ended = 0
    for session in db.scalars(select(AuthSession).where(AuthSession.user_id == user.id, AuthSession.revoked_at.is_(None))):
        session.revoked_at, session.revoke_reason = now, "password_reset"
        ended += 1
    audit(db, actor_id=p.id, action="user.password.reset", entity=user, division_id=user.division_id,
          changes={"sessions_ended": ended})
    db.commit()
    return ended


def set_user_photo(db: Session, p: Principal, user_id: uuid.UUID, media_id: uuid.UUID | None) -> User:
    """Sets (media_id) or removes (None) the employee's photo. Only someone who manages the employee, and only a
    profile_photo they uploaded themselves for the employee's home station."""
    from app.models import MediaKind
    from app.services import media as media_svc

    user = get_or_404(db, User, user_id, "User")
    if user.status == UserStatus.DELETED:
        raise NotFound("User not found")
    _assert_manageable(p, user)
    if media_id is not None:
        media_svc.claim(db, media_id, MediaKind.PROFILE_PHOTO, user.division_id, p.id, required=True, label="Photo")
    if media_id == user.photo_media_id:
        return user
    audit(db, actor_id=p.id, action="user.photo.set" if media_id else "user.photo.remove", entity=user,
          division_id=user.division_id, changes={"photo_media_id": {"from": user.photo_media_id, "to": media_id}})
    user.photo_media_id = media_id
    db.commit()
    return user


def account_summary(db: Session, p: Principal, user_id: uuid.UUID) -> dict:
    """What the administrator's profile view shows beyond the user record: creation, sign-in and permissions."""
    from app.models import AuthSession, LoginAttempt, UserCredential
    from app.security.principal import resolve_principal

    user = get_user(db, p, user_id)
    cred = db.get(UserCredential, user.id)
    creator = db.get(User, user.created_by_id) if user.created_by_id else None
    last = db.scalar(select(func.max(LoginAttempt.created_at)).where(
        LoginAttempt.user_id == user.id, LoginAttempt.success.is_(True),
        LoginAttempt.method.in_(("password", "otp_verify"))))
    sessions = db.scalar(select(func.count()).select_from(AuthSession).where(
        AuthSession.user_id == user.id, AuthSession.revoked_at.is_(None))) or 0
    perms = resolve_principal(db, user).permissions_in(user.division_id)
    return {
        "user_id": user.id, "created_at": user.created_at, "updated_at": user.updated_at,
        "created_by": {"id": creator.id, "name": creator.name, "emp_id": creator.emp_id} if creator else None,
        "division_code": user.division.code, "division_name": user.division.name, "role_name": user.role.name,
        "password_set": cred is not None, "password_changed_at": cred.password_changed_at if cred else None,
        "password_set_by": cred.source if cred else None, "last_sign_in_at": last, "active_sessions": sessions,
        "permissions": sorted(perms),
    }


def set_user_status(db: Session, p: Principal, user_id: uuid.UUID, status: UserStatus) -> User:
    user = get_or_404(db, User, user_id, "User")
    if user.status == UserStatus.DELETED:
        raise NotFound("User not found")
    if user.id == p.id:
        raise BusinessRuleViolation("You cannot change your own status")
    _assert_manageable(p, user)
    audit(db, actor_id=p.id, action=f"user.status.{status.value}", entity=user, division_id=user.division_id,
          changes={"status": {"from": user.status, "to": status}})
    user.status = status
    if status == UserStatus.DELETED:
        user.deleted_at = utcnow()
    commit_or_conflict(db, "Reactivation conflicts with an existing active user")
    return user


def get_user(db: Session, p: Principal, user_id: uuid.UUID) -> User:
    user = db.get(User, user_id)
    if user is None or user.status == UserStatus.DELETED or not _visible(p, user):
        raise NotFound("User not found")
    return user


def list_users(db: Session, p: Principal, params: PageParams, *, role_id: int | None, status: UserStatus | None,
               division_id: uuid.UUID | None, q: str | None) -> tuple[list[User], int]:
    divisions = p.require_any_division("users.read")
    if division_id is not None:
        if division_id not in divisions:
            raise Forbidden("Outside your authorized divisions", code="division_forbidden")
        divisions = [division_id]
    roles = [int(r) for r in RoleId if p.can_manage_role(r)]
    # A station's users: those whose home it is, and those assigned to it as a further station.
    assigned = select(UserDivision.user_id).where(UserDivision.division_id.in_(divisions), UserDivision.is_active.is_(True))
    stmt = select(User).where(or_(User.division_id.in_(divisions), User.id.in_(assigned)),
                              or_(User.role_id.in_(roles), User.id == p.id))
    stmt = stmt.where(User.status == status) if status else stmt.where(User.status != UserStatus.DELETED)
    if role_id:
        stmt = stmt.where(User.role_id == role_id)
    if q:
        like = f"%{q.lower()}%"
        stmt = stmt.where(or_(func.lower(User.name).like(like), func.lower(User.emp_id).like(like), User.mobile.like(like),
                              func.lower(User.email).like(like), func.lower(User.username).like(like)))
    # Sign-in and biometric registration status are shown with every user: load them in three queries, not 3 per row.
    stmt = stmt.options(selectinload(User.credential), selectinload(User.face_enrollment),
                        selectinload(User.fingerprint_enrollment), selectinload(User.assignments))
    return paginate(db, stmt.order_by(User.name, User.id), params)


PROFILE_USER_FIELDS = ("name", "name_hindi", "gender", "lang", "email", "mobile")
PROFILE_KYC_FIELDS = ("father_name", "birth_date", "education", "address")


def update_own_profile(db: Session, p: Principal, body: ProfileIn) -> User:
    """The signed-in person edits their own profile: name, language, contact details and personal details.
    The sign-in email and mobile are credentials, so changing either needs the current password."""
    from app.services.auth import require_current_password  # late import, as in reset_password

    user = p.user
    sent = body.model_dump(exclude_unset=True)
    updates = {k: sent[k] for k in PROFILE_USER_FIELDS if k in sent}
    if updates.get("email"):
        updates["email"] = updates["email"].lower()
    for required in ("name",):
        if required in updates and not updates[required]:
            raise BusinessRuleViolation("Name cannot be empty", code="validation_error")
    credentials = [k for k in ("email", "mobile") if k in updates and updates[k] != getattr(user, k)]
    if credentials:
        require_current_password(db, user, body.current_password)
    if user.username is None and updates.get("mobile"):
        updates["username"] = usernames.from_mobile(db, updates["mobile"], user_id=user.id)
    personal = {k: sent[k] for k in PROFILE_KYC_FIELDS if k in sent}
    audit(db, actor_id=p.id, action="user.profile.update", entity=user, division_id=user.division_id,
          changes={"fields": sorted([*updates, *personal]), "credentials": credentials})
    for k, v in updates.items():
        setattr(user, k, v)
    if personal:
        kyc = db.get(EmployeeKyc, user.id)
        if kyc is None:
            db.add(EmployeeKyc(user_id=user.id, documents={}, **personal))
        else:
            for k, v in personal.items():
                setattr(kyc, k, v)
    commit_or_conflict(db, "That email or mobile number is already used by another account")
    return user


def get_kyc(db: Session, p: Principal, user_id: uuid.UUID) -> EmployeeKyc:
    user = get_or_404(db, User, user_id, "User")
    if not (user.id == p.id or _visible(p, user, "users.kyc.read")):
        raise Forbidden("Not allowed to read KYC data", code="permission_denied")
    kyc = db.get(EmployeeKyc, user_id)
    if kyc is None:
        raise NotFound("No KYC record")
    audit(db, actor_id=p.id, action="user.kyc.read", entity=kyc, division_id=user.division_id)
    db.commit()
    return kyc


def put_kyc(db: Session, p: Principal, user_id: uuid.UUID, body: KycIn) -> EmployeeKyc:
    from app.models import MediaObject, MediaStatus

    user = get_or_404(db, User, user_id, "User")
    if not _visible(p, user, "users.kyc.manage"):
        raise Forbidden("Not allowed to modify KYC data", code="permission_denied")
    for media_id in body.documents.values():
        media = db.get(MediaObject, media_id)
        if media is None or media.status != MediaStatus.UPLOADED or media.division_id != user.division_id:
            raise BusinessRuleViolation(f"Document {media_id} is not an uploaded file of this division")
    data = body.model_dump(exclude={"aadhaar_number"})
    data["documents"] = {k: str(v) for k, v in body.documents.items()}
    if body.aadhaar_number:
        data["aadhaar_last4"] = body.aadhaar_number[-4:]
    kyc = db.get(EmployeeKyc, user_id)
    if kyc is None:
        kyc = EmployeeKyc(user_id=user_id, **data)
        db.add(kyc)
    else:
        for k, v in data.items():
            setattr(kyc, k, v)
    db.flush()
    audit(db, actor_id=p.id, action="user.kyc.update", entity=kyc, division_id=user.division_id,
          changes={"fields": sorted(k for k, v in data.items() if v is not None)})
    db.commit()
    return kyc


# ---- charge maps -------------------------------------------------------------------------------------------


def create_charge(db: Session, p: Principal, body: ChargeMapCreate) -> ChargeMap:
    user = get_or_404(db, User, body.user_id, "User")
    get_or_404(db, Division, body.division_id, "Division")
    if user.status != UserStatus.ACTIVE:
        raise BusinessRuleViolation("User is not active")
    if RoleId(user.role_id) not in CHARGE_ELIGIBLE_ROLES:
        raise BusinessRuleViolation("This role cannot hold temporary charge")
    if body.division_id == user.division_id:
        raise BusinessRuleViolation("User already belongs to that division")
    p.require("charge.manage", user.division_id)
    p.require("charge.manage", body.division_id)
    if not p.can_manage_role(user.role_id):
        raise Forbidden("You cannot manage users of this role", code="hierarchy_forbidden")
    overlap = db.scalar(select(ChargeMap.id).where(
        ChargeMap.user_id == user.id, ChargeMap.division_id == body.division_id, ChargeMap.is_active.is_(True),
        ChargeMap.from_date <= body.to_date, ChargeMap.to_date >= body.from_date,
    ))
    if overlap:
        raise Conflict("Overlapping charge already exists")
    charge = ChargeMap(**body.model_dump(), created_by_id=p.id)
    db.add(charge)
    db.flush()
    audit(db, actor_id=p.id, action="charge.create", entity=charge, division_id=body.division_id, changes=body.model_dump())
    db.commit()
    return charge


def end_charge(db: Session, p: Principal, charge_id: uuid.UUID) -> ChargeMap:
    charge = get_or_404(db, ChargeMap, charge_id, "Charge")
    p.require("charge.manage", charge.division_id)
    charge.is_active = False
    audit(db, actor_id=p.id, action="charge.end", entity=charge, division_id=charge.division_id)
    db.commit()
    return charge


def list_charges(db: Session, p: Principal) -> list[ChargeMap]:
    divisions = p.require_any_division("charge.manage")
    return list(db.scalars(select(ChargeMap).where(ChargeMap.division_id.in_(divisions)).order_by(ChargeMap.from_date.desc())))


def roles(db: Session) -> list[Role]:
    return list(db.scalars(select(Role).order_by(Role.level)))


def permissions(db: Session) -> list[Permission]:
    return list(db.scalars(select(Permission).order_by(Permission.module, Permission.code)))
