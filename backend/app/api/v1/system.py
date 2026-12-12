from fastapi import APIRouter, BackgroundTasks, Depends
from sqlalchemy.orm import Session

from app.db import get_db
from app.providers.external import PnrProvider, get_pnr_provider
from app.schemas.system import MasterSettings, MasterSettingsOut
from app.security.principal import Principal, get_principal
from app.services import system_settings as svc
from app.services.feedback import recheck_now

router = APIRouter(prefix="/settings", tags=["settings"])


@router.get("/master", response_model=MasterSettingsOut)
def get_master(db: Session = Depends(get_db), p: Principal = Depends(get_principal)):
    """App-wide switches (PNR fetching, SMS). Readable by anyone signed in, so the app can say what is off."""
    return svc.master_out(db)


@router.put("/master", response_model=MasterSettingsOut)
def set_master(body: MasterSettings, background: BackgroundTasks, db: Session = Depends(get_db),
               p: Principal = Depends(get_principal), provider: PnrProvider = Depends(get_pnr_provider)):
    """Super Admin only. Replaces the switches as a whole. Switching PNR fetching on starts the check of the
    feedback saved while it was off."""
    was_on = svc.pnr_fetch_enabled(db)
    out = svc.set_master(db, p, body)
    if body.pnr_fetch_enabled and not was_on:
        db.rollback()  # the background task has its own session; on SQLite this one would still hold the write lock
        background.add_task(recheck_now, provider)
    return out
