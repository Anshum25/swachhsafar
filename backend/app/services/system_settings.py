"""App-wide master settings (app_settings row "master"): switches Super Admin sets for the whole app, above
every division's policy. Defaults keep everything on until a Super Admin turns something off."""

from sqlalchemy.orm import Session

from app.errors import Forbidden
from app.models import AppSetting
from app.schemas.system import MasterSettings
from app.security.principal import Principal
from app.services.common import audit

MASTER = "master"


def get_master(db: Session) -> MasterSettings:
    row = db.get(AppSetting, MASTER)
    return MasterSettings.model_validate(row.settings if row else {})


def master_out(db: Session) -> dict:
    row = db.get(AppSetting, MASTER)
    return {**get_master(db).model_dump(), "updated_at": row.updated_at if row else None}


def set_master(db: Session, p: Principal, body: MasterSettings) -> dict:
    if not p.is_super_admin:
        raise Forbidden("Only Super Admin can change the master settings", code="permission_denied")
    row = db.get(AppSetting, MASTER)
    before = MasterSettings.model_validate(row.settings if row else {}).model_dump()
    new = body.model_dump()
    if row is None:
        row = AppSetting(key=MASTER, settings=new, updated_by_id=p.id)
        db.add(row)
    else:
        row.settings = new
        row.updated_by_id = p.id
    changes = {k: {"from": v, "to": new[k]} for k, v in before.items() if v != new[k]}
    audit(db, actor_id=p.id, action="settings.master.update", entity=row, division_id=None, changes=changes)
    db.commit()
    return master_out(db)


def pnr_fetch_enabled(db: Session) -> bool:
    return get_master(db).pnr_fetch_enabled


def sms_enabled(db: Session) -> bool:
    return get_master(db).sms_enabled

