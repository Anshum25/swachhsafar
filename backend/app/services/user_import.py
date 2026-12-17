"""Bulk user import into one division (POST /users/import).

Rows arrive already mapped onto our fields (schemas/user_import.py). Each row is checked and written inside its
own savepoint, so one bad row is reported and skipped while the rest go in. With dry_run the whole transaction is
rolled back at the end: the administrator sees exactly what an import would do, row by row, before doing it.

Values are cleaned the way the old Swachh Safar export writes them: "0000-00-00" dates, legacy role ids (which
match ours), status 1/0/2, unsalted MD5 passwords (kept, and upgraded to scrypt at first sign-in) and the MD5 of
an empty password meaning "no password". Full Aadhaar numbers are never stored: only the last 4 digits, as KYC."""

import re
from datetime import date, datetime, timedelta

from pydantic import EmailStr, TypeAdapter, ValidationError
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.errors import BusinessRuleViolation
from app.models import Division, EmployeeKyc, User, UserStatus
from app.models.security import UserCredential
from app.schemas.common import Username
from app.schemas.user_import import UserImportIn, UserImportOut, UserImportRow, UserImportRowResult
from app.security import passwords
from app.security.principal import Principal
from app.services import usernames
from app.services.common import audit, get_or_404
from app.timeutil import utcnow

ROLE_ALIASES = {
    "super admin": 1, "superadmin": 1,
    "admin": 2, "administrator": 2,
    "division manager": 7, "divisional manager": 7,
    "manager": 3,
    "supervisor": 4, "ehk": 4, "supervisor/ehk": 4, "supervisor / ehk": 4,
    "janitor": 5, "cleaner": 5, "staff": 5,
    "employee": 10, "office employee": 10,
    "contractor": 6,
    "acca": 8, "ac coach attendant": 8,
    "acca cum supervisor": 9, "acca supervisor": 9, "acca/supervisor": 9,
}
_EMPTY = {"", "null", "none", "nan", "-", "0000-00-00", "0000-00-00 00:00:00"}
_EMAIL = TypeAdapter(EmailStr)
_MOBILE = re.compile(r"^[6-9][0-9]{9}$")
_USERNAME = TypeAdapter(Username)


def _clean(v: str | None) -> str | None:
    if v is None:
        return None
    v = v.strip()
    return None if v.lower() in _EMPTY else v


def _role(v: str | None) -> int | None:
    if v is None:
        return None
    if re.fullmatch(r"\d+(\.0+)?", v):
        n = int(float(v))
        return n if 1 <= n <= 7 else None  # the old system's numbers: the ACCA roles (8, 9) are ours alone, by name only
    return ROLE_ALIASES.get(re.sub(r"[\s-]+", " ", v.lower()).strip())


def _status(v: str | None) -> UserStatus | None:
    """None means the source marks the row deleted."""
    s = (v or "active").lower()
    if s in {"1", "active", "yes", "y", "true", "enabled"}:
        return UserStatus.ACTIVE
    if s in {"0", "inactive", "no", "n", "false", "disabled"}:
        return UserStatus.INACTIVE
    if s in {"2", "deleted", "removed"}:
        return None
    raise ValueError(f'Unknown status "{v}"')


def _date(v: str | None) -> date | None:
    if v is None:
        return None
    if re.fullmatch(r"\d{4,5}(\.0+)?", v):  # Excel serial day number
        return date(1899, 12, 30) + timedelta(days=int(float(v)))
    for fmt in ("%Y-%m-%d", "%Y-%m-%d %H:%M:%S", "%d-%m-%Y", "%d/%m/%Y", "%d.%m.%Y", "%Y/%m/%d"):
        try:
            return datetime.strptime(v, fmt).date()
        except ValueError:
            pass
    raise ValueError(v)


def _mobile(v: str | None) -> str | None:
    if v is None:
        return None
    digits = re.sub(r"\D", "", v)
    if len(digits) == 12 and digits.startswith("91"):
        digits = digits[2:]
    elif len(digits) == 11 and digits.startswith("0"):
        digits = digits[1:]
    return digits if _MOBILE.match(digits) else ""


def import_users(db: Session, p: Principal, body: UserImportIn) -> UserImportOut:
    division = get_or_404(db, Division, body.division_id, "Division")
    if not division.is_active:
        raise BusinessRuleViolation("Division is inactive")
    p.require("users.manage", division.id)
    kyc_allowed = p.has("users.kyc.manage", division.id)

    live = User.status != UserStatus.DELETED
    emp_ids = {r.emp_id.strip().lower() for r in body.rows if r.emp_id and r.emp_id.strip()}
    existing = {u.emp_id.lower(): u for u in db.scalars(select(User).where(live, func.lower(User.emp_id).in_(emp_ids)))} if emp_ids else {}
    taken_email = {e.lower(): uid for uid, e in db.execute(select(User.id, User.email).where(live, User.email.is_not(None)))}
    taken_mobile = {m: uid for uid, m in db.execute(select(User.id, User.mobile).where(live, User.mobile.is_not(None)))}
    seen_emp: set[str] = set()

    results: list[UserImportRowResult] = []
    for row in body.rows:
        res = UserImportRowResult(row=row.row, emp_id=_clean(row.emp_id), name=_clean(row.name), action="error")
        try:
            sp = db.begin_nested()
            try:
                _one(db, p, division, kyc_allowed, body.update_existing, row, res, existing, taken_email, taken_mobile, seen_emp)
                sp.commit()
            except IntegrityError:
                sp.rollback()
                res.action, res.messages = "error", res.messages + ["Employee ID, username, email or mobile already in use"]
            except Exception:
                sp.rollback()
                raise
        except _RowError as exc:
            res.action = "error"
            res.messages.append(str(exc))
        results.append(res)

    count = lambda a: sum(1 for r in results if r.action == a)  # noqa: E731
    out = UserImportOut(dry_run=body.dry_run, created=count("create"), updated=count("update"),
                        skipped=count("skip"), errors=count("error"), results=results)
    if body.dry_run:
        db.rollback()
    else:
        audit(db, actor_id=p.id, action="user.import", entity=division, division_id=division.id,
              changes={"rows": len(body.rows), "created": out.created, "updated": out.updated,
                       "skipped": out.skipped, "errors": out.errors})
        db.commit()
    return out


class _RowError(Exception):
    pass


def _one(db, p, division, kyc_allowed, update_existing, row: UserImportRow, res: UserImportRowResult,
         existing, taken_email, taken_mobile, seen_emp) -> None:
    warn = res.messages.append
    emp_id, name = res.emp_id, res.name
    if not emp_id:
        raise _RowError("Employee ID is missing")
    if len(emp_id) > 32:
        raise _RowError("Employee ID is longer than 32 characters")
    if not name or len(name) < 2:
        raise _RowError("Name is missing")
    if emp_id.lower() in seen_emp:
        raise _RowError("Employee ID appears more than once in the file")
    seen_emp.add(emp_id.lower())
    try:
        status = _status(_clean(row.status))
    except ValueError as exc:
        raise _RowError(str(exc)) from None
    if status is None:
        res.action = "skip"
        warn("Marked deleted in the file")
        return

    role_text = _clean(row.role)
    role_id = _role(role_text)
    if role_id is None:
        raise _RowError(f'Unknown role "{role_text}"' if role_text else "Role is missing")
    if not p.can_manage_role(role_id):
        raise _RowError("You cannot assign this role")

    current = existing.get(emp_id.lower())
    if current is not None:
        if not update_existing:
            res.action = "skip"
            warn("Already exists" + ("" if current.division_id == division.id else " at another station"))
            return
        if current.division_id != division.id:
            raise _RowError("This Employee ID belongs to another station")
        if not p.can_manage_role(current.role_id):
            raise _RowError("You cannot manage this user's current role")
    me = current.id if current else None

    fields: dict = {"name": name[:100], "role_id": role_id, "status": status}
    if len(name) > 100:
        warn("Name cut to 100 characters")
    for key, limit in (("name_hindi", 100), ("designation", 100)):
        v = _clean(getattr(row, key))
        if v:
            fields[key] = v[:limit]
    email = _clean(row.email)
    if email:
        try:
            email = _EMAIL.validate_python(email).lower()
        except ValidationError:
            warn(f'Email "{email}" is not valid: left out')
            email = None
        if email and taken_email.get(email, me) != me:
            warn(f"Email {email} is used by another user: left out")
            email = None
        if email:
            fields["email"] = email
    mobile = _mobile(_clean(row.mobile))
    if mobile == "":
        warn(f'Mobile "{_clean(row.mobile)}" is not a valid Indian mobile number: left out')
    elif mobile:
        if taken_mobile.get(mobile, me) != me:
            warn(f"Mobile {mobile} is used by another user: left out")
        else:
            fields["mobile"] = mobile
    if current is None and usernames.taken(db, emp_id.lower(), fields=("username",)):
        raise _RowError("This Employee ID is another user's username")
    username = _clean(row.username)
    if username:
        try:
            username = _USERNAME.validate_python(username)
        except ValidationError:
            warn(f'Username "{username}" is not valid (3-50 letters, digits, . _ -): left out')
            username = None
        if username and usernames.taken(db, username, user_id=me):
            warn(f"Username {username} is used by another user: left out")
            username = None
    if not username and (current is None or current.username is None):
        username = usernames.from_mobile(db, fields.get("mobile"), user_id=me)
    if username:
        fields["username"] = username
    gender = (_clean(row.gender) or "").upper()[:1]
    if gender in {"M", "F", "O"}:
        fields["gender"] = gender
    elif gender:
        warn(f'Gender "{row.gender}" not understood: left out')
    lang = (_clean(row.lang) or "").lower()
    if lang in {"en", "hi", "english", "hindi"}:
        fields["lang"] = lang[:2] if lang in {"en", "hi"} else {"english": "en", "hindi": "hi"}[lang]

    if current is None:
        user = User(emp_id=emp_id, division_id=division.id, created_by_id=p.id, lang=fields.pop("lang", "en"), **fields)
        db.add(user)
        db.flush()
        audit(db, actor_id=p.id, action="user.import.create", entity=user, division_id=division.id,
              changes={k: v for k, v in fields.items() if k != "status"} | {"emp_id": emp_id})
        res.action = "create"
    else:
        user = current
        changes = {k: v for k, v in fields.items() if getattr(user, k) != v}
        for k, v in changes.items():
            setattr(user, k, v)
        db.flush()
        audit(db, actor_id=p.id, action="user.import.update", entity=user, division_id=division.id,
              changes={k: str(v) for k, v in changes.items()})
        res.action = "update"
        if not changes:
            warn("No changes to the profile")
    if "email" in fields:
        taken_email[fields["email"]] = user.id
    if "mobile" in fields:
        taken_mobile[fields["mobile"]] = user.id
    existing[emp_id.lower()] = user

    _password(db, user, row, warn)
    _kyc(db, user, row, kyc_allowed, warn)


def _password(db: Session, user: User, row: UserImportRow, warn) -> None:
    plain = row.password if row.password and row.password.strip() else None
    md5 = passwords.legacy_md5_hash(_clean(row.password_md5) or "")
    if plain is None and md5 is None:
        if user.credential is None:
            warn("No password: sign-in not created (use Create sign-in, or face / fingerprint)")
        return
    if user.credential is not None:
        warn("Already has a password: left unchanged")
        return
    if plain is not None and len(plain) < 8:
        warn("Password shorter than 8 characters: sign-in not created")
        return
    hashed = passwords.hash_password(plain) if plain is not None else md5
    db.add(UserCredential(user_id=user.id, password_hash=hashed, source="import", password_changed_at=utcnow()))
    db.flush()
    db.expire(user, ["credential"])
    if plain is None:
        warn("Old password kept: it is upgraded to the new format at first sign-in")


def _kyc(db: Session, user: User, row: UserImportRow, allowed: bool, warn) -> None:
    data: dict = {}
    for key, limit in (("father_name", 100), ("rail_reg_id", 32), ("education", 100), ("address", 1000)):
        v = _clean(getattr(row, key))
        if v:
            data[key] = v[:limit]
    for key, label in (("birth_date", "Birth date"), ("first_engaged_on", "Joining date")):
        try:
            d = _date(_clean(getattr(row, key)))
        except ValueError as exc:
            warn(f'{label} "{exc}" not understood: left out')
            continue
        if d:
            data[key] = d
    aadhaar = re.sub(r"\D", "", _clean(row.aadhaar_number) or "")
    if aadhaar:
        if len(aadhaar) == 12:
            data["aadhaar_last4"] = aadhaar[-4:]
        else:
            warn("Aadhaar number is not 12 digits: left out")
    if not data:
        return
    if not allowed:
        warn("KYC details left out: you may not edit KYC")
        return
    kyc = db.get(EmployeeKyc, user.id)
    if kyc is None:
        db.add(EmployeeKyc(user_id=user.id, documents={}, **data))
    else:
        for k, v in data.items():
            setattr(kyc, k, v)
    db.flush()

