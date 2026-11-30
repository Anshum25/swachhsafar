import logging
import uuid
from collections.abc import Callable
from datetime import datetime, timedelta

from pydantic import BaseModel, ValidationError
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, selectinload

from app.errors import AppError, Conflict
from app.models.base import TZDateTime
from app.sqlcompat import days_ago_date
from app.models import (
    ComplaintCategory,
    ComplaintDepartment,
    Division,
    InventoryItem,
    Journey,
    QuestionBank,
    StaffAllocation,
    SyncOperation,
    Train,
)
from app.schemas.complaints import CategoryOut, ComplaintIn, DepartmentOut
from app.schemas.feedback import PassengerFeedbackStart, QuestionBankOut, RailwayFeedbackIn
from app.schemas.inventory import ItemOut, TxnIn
from app.schemas.journeys import JourneyOut
from app.schemas.operations import AttendanceIn, InspectionIn
from app.schemas.org import DivisionOut
from app.schemas.sync import SyncBatchIn
from app.schemas.trains import TrainOut
from app.security.principal import Principal
from app.schemas.faces import FaceProfileOut
from app.schemas.fingerprints import FingerprintProfileOut
from app.services import attendance, complaints, faces, feedback, fingerprints, inspections, inventory
from app.services import station_activities
from app.schemas.station_activities import StationActivityIn
from app.services import clients as clients_svc
from app.services import journeys as journey_svc
from app.services.policy import get_policy
from app.services import security as security_svc
from app.schemas.security import SecurityEventIn
from app.models import SecurityEvent

# Records may commit slightly out of updated_at order; re-sending a small window keeps deltas lossless.
CURSOR_OVERLAP = timedelta(seconds=120)
log = logging.getLogger(__name__)

Handler = Callable[[Session, Principal, BaseModel, uuid.UUID], tuple[object, bool]]

HANDLERS: dict[str, tuple[type[BaseModel], Handler]] = {
    "attendance.create": (AttendanceIn, lambda db, p, b, op: attendance.create(db, p, b, sync_op_id=op, commit=False)),
    "inspection.create": (InspectionIn, lambda db, p, b, op: inspections.create(db, p, b, sync_op_id=op, commit=False)),
    "feedback.passenger.start": (PassengerFeedbackStart, lambda db, p, b, op: _passenger_start(db, p, b)),
    "feedback.railway.create": (RailwayFeedbackIn, lambda db, p, b, op: feedback.create_railway(db, p, b, commit=False)),
    "complaint.create": (ComplaintIn, lambda db, p, b, op: complaints.create(db, p, b, commit=False)),
    "inventory.record": (TxnIn, lambda db, p, b, op: inventory.record(db, p, b, commit=False)),
    "security.event": (SecurityEventIn, lambda db, p, b, op: _security_event(db, p, b)),
    "station_activity.create": (StationActivityIn,
                                lambda db, p, b, op: station_activities.create(db, p, b, sync_op_id=op, commit=False)),
}


def _security_event(db: Session, p: Principal, body: SecurityEventIn):
    """A security observation the device recorded (possibly offline). Idempotent by the event id."""
    existing = db.get(SecurityEvent, body.id)
    if existing is not None:
        return existing, True
    division = body.division_id if body.division_id and p.can_access_division(body.division_id) else None
    security_svc.record(db, type=body.type, severity=body.severity, source="device", user_id=p.id, device_id=p.device_id,
                        session_id=p.session_id, division_id=division, details=body.details,
                        occurred_at=body.occurred_at, event_id=body.id)
    db.flush()
    return db.get(SecurityEvent, body.id), False

# Errors that a later retry can resolve (dependency not ready / transient). Everything else is final.
RETRYABLE_CODES = {"media_pending", "pnr_unavailable", "sms_unavailable", "service_unavailable", "rate_limited"}


def _passenger_start(db: Session, p: Principal, body: PassengerFeedbackStart):
    # start_passenger commits on its own; verification (PNR/OTP) always needs a live online step afterwards.
    return feedback.start_passenger(db, p, body)


def process_batch(db: Session, p: Principal, body: SyncBatchIn) -> list[dict]:
    if p.device_id and body.device_id != p.device_id:
        from app.errors import Forbidden
        raise Forbidden("Device mismatch for active session", code="device_mismatch")
    results = []
    for op in body.operations:
        stored = db.get(SyncOperation, op.op_id)
        if stored is not None:
            if stored.user_id != p.id:
                results.append(dict(op_id=op.op_id, type=op.type, outcome="rejected", http_status=409,
                                    error={"code": "op_id_reused", "message": "Operation id belongs to another user"}))
                continue
            results.append({**stored.result, "replayed": True})
            continue
        results.append(_run(db, p, body.device_id, op.op_id, op.type, op.payload))
    return results


def _run(db: Session, p: Principal, device_id: str, op_id: uuid.UUID, op_type: str, payload: dict) -> dict:
    schema, handler = HANDLERS[op_type]
    entity_id = payload.get("id")
    base = dict(op_id=op_id, type=op_type)
    try:
        model = schema.model_validate(payload)
    except ValidationError as exc:
        errors = [{"loc": list(e["loc"]), "msg": e["msg"]} for e in exc.errors()]
        return _store(db, p, device_id, op_type, entity_id, dict(base, outcome="rejected", http_status=422,
                      error={"code": "validation_error", "message": "Payload validation failed", "details": errors}))
    savepoint = db.begin_nested()
    try:
        record, replayed = handler(db, p, model, op_id)
        if savepoint.is_active:
            savepoint.commit()
        db.commit()
    except AppError as exc:
        if savepoint.is_active:
            savepoint.rollback()
        db.rollback()
        result = dict(base, http_status=exc.status_code, error={"code": exc.code, "message": exc.message, "details": exc.details})
        if exc.code in RETRYABLE_CODES or exc.status_code >= 500:
            return dict(result, outcome="retry")  # not stored: the device keeps the op pending and resends it
        return _store(db, p, device_id, op_type, model.id, dict(result, outcome="conflict" if isinstance(exc, Conflict) else "rejected"))
    except Exception:
        log.exception("sync op %s (%s) failed", op_id, op_type)
        db.rollback()
        return dict(base, outcome="retry", http_status=500, error={"code": "internal_error", "message": "Unexpected server error"})
    return _store(db, p, device_id, op_type, model.id, dict(base, outcome="acknowledged", http_status=200 if replayed else 201,
                  entity_id=model.id, replayed=replayed, server_timestamp=getattr(record, "server_timestamp", None)
                  or getattr(record, "created_at", None)))


def _store(db: Session, p: Principal, device_id: str, op_type: str, entity_id, result: dict) -> dict:
    try:
        entity_uuid = uuid.UUID(str(entity_id))
    except (TypeError, ValueError):
        return result  # unparseable payload id: nothing to key the outcome on; client must fix the record
    db.add(SyncOperation(op_id=result["op_id"], user_id=p.id, device_id=device_id, op_type=op_type, entity_id=entity_uuid,
                         outcome=result["outcome"], http_status=result["http_status"],
                         result={k: (str(v) if isinstance(v, (uuid.UUID, datetime)) else v) for k, v in result.items()}))
    db.commit()
    return result


def get_operation(db: Session, p: Principal, op_id: uuid.UUID) -> dict | None:
    stored = db.get(SyncOperation, op_id)
    if stored is None or stored.user_id != p.id:
        return None
    return {**stored.result, "replayed": True}


def changes(db: Session, p: Principal, since: datetime | None) -> dict:
    cursor = db.scalar(select(func.now(type_=TZDateTime())))
    after = since - CURSOR_OVERLAP if since else None
    divisions = p.scope_divisions()

    def newer(col):
        return [col > after] if after else []

    trains = db.scalars(select(Train).options(selectinload(Train.coaches))
                        .where(Train.division_id.in_(divisions), *newer(Train.updated_at))).all()
    items = db.scalars(select(InventoryItem).where(InventoryItem.division_id.in_(divisions), *newer(InventoryItem.updated_at))).all()
    banks = db.scalars(select(QuestionBank).options(selectinload(QuestionBank.questions)).where(
        or_(QuestionBank.division_id.in_(divisions), QuestionBank.division_id.is_(None)), *newer(QuestionBank.updated_at))).all()
    deps = db.scalars(select(ComplaintDepartment).where(ComplaintDepartment.division_id.in_(divisions), *newer(ComplaintDepartment.updated_at))).all()
    cats = db.scalars(select(ComplaintCategory).where(ComplaintCategory.division_id.in_(divisions), *newer(ComplaintCategory.updated_at))).all()
    div_rows = db.scalars(select(Division).where(Division.id.in_(divisions), *newer(Division.updated_at))).all()

    jstmt = select(Journey).options(selectinload(Journey.coaches)).where(
        Journey.division_id.in_(divisions), Journey.end_date >= days_ago_date(db, 7))
    full_divs = [d for d in divisions if p.has("journeys.read_all", d)]
    involved = or_(Journey.supervisor_id == p.id, Journey.id.in_(select(StaffAllocation.journey_id).where(StaffAllocation.user_id == p.id)))
    jstmt = jstmt.where(or_(Journey.division_id.in_(full_divs), involved) if full_divs else involved)
    if after:
        touched = select(StaffAllocation.journey_id).where(StaffAllocation.updated_at > after)
        jstmt = jstmt.where(or_(Journey.updated_at > after, Journey.id.in_(touched)))
    journeys = []
    for j in db.scalars(jstmt).unique():
        # A planned journey with no supervisor yet is not sent to phones: nobody can work on it, and the
        # device database requires a supervisor (src/database/operationalMigrations.js). It goes out once
        # one is assigned, which touches updated_at.
        if j.supervisor_id is None or not journey_svc.can_see(db, p, j):
            continue
        out = JourneyOut.model_validate(journey_svc.to_out(j)).model_dump(mode="json")
        out["staff"] = [{k: str(v) if v is not None and not isinstance(v, int) else v for k, v in s.items()}
                        for s in journey_svc.list_staff(db, p, j.id, include_removed=True)]
        journeys.append(out)

    dump = lambda schema, rows: [schema.model_validate(r).model_dump(mode="json") for r in rows]  # noqa: E731
    # Tasks and crew records change without the journey row changing, so they are read for every journey this
    # device holds, not only the journeys sent in this response.
    held = station_activities.journeys_for_device(db, p, divisions, days_ago_date(db, 7))
    station = station_activities.changes_for_device(db, p, divisions, held, after)
    # Face descriptors for offline attendance verification: always the complete set this device needs
    # (the device replaces its copy), so a removed registration disappears at the next pull.
    face_profiles = dump(FaceProfileOut, faces.profiles_for_device(db, p, divisions))
    fingerprint_profiles = dump(FingerprintProfileOut, fingerprints.profiles_for_device(db, p, divisions))
    return dict(
        cursor=cursor, full=since is None,
        divisions=dump(DivisionOut, div_rows),
        policies={str(d): get_policy(db, d).model_dump() for d in divisions},
        trains=dump(TrainOut, trains), inventory_items=dump(ItemOut, items), question_banks=dump(QuestionBankOut, banks),
        complaint_departments=dump(DepartmentOut, deps), complaint_categories=dump(CategoryOut, cats), journeys=journeys,
        face_profiles=face_profiles,
        fingerprint_profiles=fingerprint_profiles,
        # The user's own client: which modules the office is subscribed to, and how its wallet stands.
        # Sent on every pull, not only a full one, so removing a module reaches the phone at the next sync
        # and a module the office no longer pays for stops appearing even while the device is offline.
        client=(lambda c: c.model_dump(mode="json") if c else None)(clients_svc.client_summary(db, p)),
        **station,
    )

