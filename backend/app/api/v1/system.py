from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.db import get_db
from app.schemas.system import MasterSettings, MasterSettingsOut
from app.security.principal import Principal, get_principal
from app.services import system_settings as svc

router = APIRouter(prefix="/settings", tags=["settings"])


@router.get("/master", response_model=MasterSettingsOut)
def get_master(db: Session = Depends(get_db), p: Principal = Depends(get_principal)):
    """App-wide switches (PNR fetching, SMS). Readable by anyone signed in, so the app can say what is off."""
    return svc.master_out(db)


@router.put("/master", response_model=MasterSettingsOut)
def set_master(body: MasterSettings, db: Session = Depends(get_db), p: Principal = Depends(get_principal)):
    """Super Admin only. Replaces the switches as a whole."""
    return svc.set_master(db, p, body)
