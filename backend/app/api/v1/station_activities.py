"""Station activities (garbage collection, carriage watering): Train Master configuration, a journey's
stations with their status, and the station-wise report. Captures are not posted here: they arrive through
POST /sync/batch as "station_activity.create", saved on the device first."""

import uuid
from datetime import date
from typing import Literal

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import ActivityType
from app.schemas.common import Page, PageParams
from app.schemas.station_activities import (
    ActivitiesUpdate,
    ActivityConfigOut,
    ActivityStationsOut,
    JourneyActivityOut,
    StationActivityReportRow,
    StationsReplace,
)
from app.security.principal import Principal, get_principal
from app.services import station_activities as svc

router = APIRouter(tags=["station activities"])


@router.get("/trains/{train_id}/activities", response_model=list[ActivityConfigOut])
def get_activities(train_id: uuid.UUID, db: Session = Depends(get_db), p: Principal = Depends(get_principal)):
    """Whether garbage collection and carriage watering are on for the train, and at which stations. Lists only
    the activities the caller's office subscribes to and the caller may see."""
    return svc.get_config(db, p, train_id)


@router.put("/trains/{train_id}/activities", response_model=list[ActivityConfigOut])
def put_activities(train_id: uuid.UUID, body: ActivitiesUpdate, db: Session = Depends(get_db),
                   p: Principal = Depends(get_principal)):
    """Switch activities on or off and set whether remarks are required. Needs `<activity>.config.manage` for
    every activity given; journeys with no record for it yet follow the change."""
    return svc.update_config(db, p, train_id, body)


@router.get("/trains/{train_id}/activities/{activity_type}/stations", response_model=ActivityStationsOut)
def get_stations(train_id: uuid.UUID, activity_type: ActivityType, db: Session = Depends(get_db),
                 p: Principal = Depends(get_principal)):
    return svc.get_stations(db, p, train_id, activity_type)


@router.put("/trains/{train_id}/activities/{activity_type}/stations", response_model=ActivityStationsOut)
def put_stations(train_id: uuid.UUID, activity_type: ActivityType, body: StationsReplace, db: Session = Depends(get_db),
                 p: Principal = Depends(get_principal)):
    """Replace the stations the activity applies to. Codes must be on the train's route; they are kept in route
    order. A station left out is deactivated (kept), and comes back as it was when chosen again."""
    return svc.replace_stations(db, p, train_id, activity_type, body)


@router.get("/journeys/{journey_id}/activities/{activity_type}", response_model=JourneyActivityOut)
def journey_activity(journey_id: uuid.UUID, activity_type: ActivityType, db: Session = Depends(get_db),
                     p: Principal = Depends(get_principal)):
    """The journey's stations for the activity in route order (outbound, then return), each done or pending
    with its records and photo ids."""
    return svc.journey_activity(db, p, journey_id, activity_type)


@router.get("/reports/station-activities", response_model=Page[StationActivityReportRow])
def report(activity_type: ActivityType, division_id: uuid.UUID | None = None, train_id: uuid.UUID | None = None,
           journey_id: uuid.UUID | None = None, date_from: date | None = None, date_to: date | None = None,
           status: Literal["done", "pending"] | None = None, station_code: str | None = None,
           location_flagged: bool | None = None, params: PageParams = Depends(), db: Session = Depends(get_db),
           p: Principal = Depends(get_principal)):
    """Station-wise status per journey station: done or pending, records, photos, who captured and when, and
    whether any record was saved without a location fix or flagged. Journey date range; `<activity>.read`."""
    items, total = svc.report(db, p, params, activity=activity_type, division_id=division_id, train_id=train_id,
                              journey_id=journey_id, date_from=date_from, date_to=date_to, status=status,
                              station_code=station_code, flagged=location_flagged)
    return Page(items=items, total=total, page=params.page, page_size=params.page_size)
