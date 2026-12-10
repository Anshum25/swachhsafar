"""Usernames (users.username): what an employee types, with their password, to sign in.

An Employee ID or email signs in too, so a username may not be another employee's username, Employee ID or
mobile number, and a new Employee ID may not be another employee's username: what is typed on the sign-in page
always means one person. An email cannot clash, because a username has no "@"."""

import uuid

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.errors import Conflict
from app.models import User, UserStatus


def taken(db: Session, value: str, *, user_id: uuid.UUID | None = None, fields=("username", "emp_id", "mobile")) -> bool:
    """Is `value` (lower case) already the username, Employee ID or mobile of someone other than `user_id`?"""
    stmt = select(User.id).where(User.status != UserStatus.DELETED,
                                 or_(*(func.lower(getattr(User, f)) == value for f in fields)))
    if user_id is not None:
        stmt = stmt.where(User.id != user_id)
    return db.scalar(stmt.limit(1)) is not None


def require_free(db: Session, username: str, *, user_id: uuid.UUID | None = None) -> None:
    if taken(db, username, user_id=user_id):
        message = f'The username "{username}" is already used by another employee. Choose another one.'
        raise Conflict(message, code="username_taken", details=[{"loc": ["body", "username"], "msg": message}])


def require_emp_id_free(db: Session, emp_id: str, *, user_id: uuid.UUID | None = None) -> None:
    """Employee IDs also sign in (services/auth), so one may not be another employee's username. Changing an
    existing employee's (`user_id`) also refuses another's Employee ID in any letter case."""
    if taken(db, emp_id.lower(), user_id=user_id, fields=("username",)):
        message = f'"{emp_id}" is already the username of another employee.'
        raise Conflict(message, code="duplicate", details=[{"loc": ["body", "emp_id"], "msg": message}])
    if user_id is not None and taken(db, emp_id.lower(), user_id=user_id, fields=("emp_id",)):
        message = f'The Employee ID "{emp_id}" is already used by another employee.'
        raise Conflict(message, code="duplicate", details=[{"loc": ["body", "emp_id"], "msg": message}])


def from_mobile(db: Session, mobile: str | None, *, user_id: uuid.UUID | None = None) -> str | None:
    """The username of an employee given none: their mobile number, unless somebody else signs in with it."""
    return mobile if mobile and not taken(db, mobile, user_id=user_id) else None


def for_super_admin(db: Session) -> str:
    """"superadmin", or the next free "superadmin2", "superadmin3"..."""
    n = 1
    while taken(db, name := "superadmin" if n == 1 else f"superadmin{n}"):
        n += 1
    return name
