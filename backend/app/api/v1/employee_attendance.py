"""Employee attendance: work locations (Master data), the employee's check-in / check-out, their records and the
report. Online only; see app/services/employee_attendance.py."""

import uuid
from datetime import date

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.db import get_db
from app.schemas.common import Page, PageParams
from app.schemas.employee_attendance import (
    CheckIn,
    CheckOut,
    EmployeesReplace,
    LocationIn,
    LocationOut,
    LocationUpdate,
    MyDay,
    RecordOut,
)
from app.security.principal import Principal, get_principal
from app.services import employee_attendance as svc

router = APIRouter(prefix="/employee-attendance", tags=["employee attendance"])


@router.get("/locations", response_model=list[LocationOut])
def locations(division_id: uuid.UUID | None = None, db: Session = Depends(get_db), p: Principal = Depends(get_principal)):
    """Work locations with the employees who check in at each. `employee_attendance.read` or `.locations.manage`."""
    return svc.list_locations(db, p, division_id)


@router.post("/locations", response_model=LocationOut, status_code=201)
def create_location(body: LocationIn, db: Session = Depends(get_db), p: Principal = Depends(get_principal)):
    return svc.create_location(db, p, body)


@router.patch("/locations/{location_id}", response_model=LocationOut)
def update_location(location_id: uuid.UUID, body: LocationUpdate, db: Session = Depends(get_db),
                    p: Principal = Depends(get_principal)):
    return svc.update_location(db, p, location_id, body)


@router.put("/locations/{location_id}/employees", response_model=LocationOut)
def replace_employees(location_id: uuid.UUID, body: EmployeesReplace, db: Session = Depends(get_db),
                      p: Principal = Depends(get_principal)):
    """Replace who may check in at the location: active Employees of its station."""
    return svc.replace_employees(db, p, location_id, body)


@router.get("/me", response_model=MyDay)
def my_day(db: Session = Depends(get_db), p: Principal = Depends(get_principal)):
    """The signed-in employee's card: today's date, their locations, and today's (or the open) record."""
    return svc.my_day(db, p)


@router.post("/check-in", response_model=RecordOut, status_code=201)
def check_in(body: CheckIn, db: Session = Depends(get_db), p: Principal = Depends(get_principal)):
    """Check in with a selfie, within the radius of one of the employee's locations. 422 `outside_area` says how far."""
    return svc.check_in(db, p, body)


@router.post("/check-out", response_model=RecordOut)
def check_out(body: CheckOut, db: Session = Depends(get_db), p: Principal = Depends(get_principal)):
    """Check out of the open check-in (`id`), with a selfie, within the radius of the same location."""
    return svc.check_out(db, p, body)


@router.get("/records", response_model=Page[RecordOut])
def records(mine: bool = False, division_id: uuid.UUID | None = None, user_id: uuid.UUID | None = None,
            location_id: uuid.UUID | None = None, date_from: date | None = None, date_to: date | None = None,
            params: PageParams = Depends(), db: Session = Depends(get_db), p: Principal = Depends(get_principal)):
    """`mine=true`: the caller's own records. Otherwise everyone's (`employee_attendance.read`), the report."""
    items, total = svc.records(db, p, params, mine=mine, division_id=division_id, user_id=user_id, location_id=location_id,
                               date_from=date_from, date_to=date_to)
    return Page(items=items, total=total, page=params.page, page_size=params.page_size)
