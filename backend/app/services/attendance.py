import hashlib
import json
import uuid

from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.errors import AppError, BusinessRuleViolation, Conflict, Forbidden, NotFound
from app.models import (Attendance, FaceEnrollment, FingerprintEnrollment, Journey, MediaKind, StaffAllocation,
                        VerificationStatus)
from app.schemas.common import PageParams
from app.schemas.operations import AttendanceIn, GroupAttendanceIn, ReviewIn
from app.security.principal import Principal
from app.services import security
from app.services import media, route_window
from app.services.common import audit, check_replay, get_or_404, paginate
from app.services.journeys import STAFF_ORDER, check_capture_window, get_journey, is_allocated
from app.services.trains import leg_over, returns_close_going, stage_missed, stages_of, window_of
from app.services.policy import get_policy
from app.timeutil import today_ist, utcnow


def _check_face(db: Session, policy, body: AttendanceIn) -> None:
    """Division requires face verification: the employee must have registered faces and the device must have
    matched the photo against them with the same model, within the division's threshold."""
    enrollment = db.get(FaceEnrollment, body.employee_id)
    if enrollment is None:
        raise BusinessRuleViolation("No registered face for this employee; an administrator must register it first",
                                    code="face_not_enrolled")
    if body.face_distance is None or body.face_model != enrollment.model:
        raise BusinessRuleViolation("Face verification is required for attendance in this division", code="face_not_verified")
    if body.face_distance > policy.face_match_threshold:
        raise BusinessRuleViolation("The attendance photo does not match the employee's registered face",
                                    code="face_mismatch", details={"distance": body.face_distance, "threshold": policy.face_match_threshold})


def _check_fingerprint(db: Session, policy, body: AttendanceIn) -> None:
    """Division accepts fingerprint verification: the employee must have registered fingerprints and the
    device must have matched a finger against them with the same matcher, at or above the division's score."""
    enrollment = db.get(FingerprintEnrollment, body.employee_id)
    if enrollment is None:
        raise BusinessRuleViolation("No registered fingerprints for this employee; an administrator must register them first",
                                    code="fingerprint_not_enrolled")
    if body.fingerprint_matcher != enrollment.matcher:
        raise BusinessRuleViolation("Fingerprint verification is required for attendance in this division",
                                    code="fingerprint_not_verified")
    if body.fingerprint_score < policy.fingerprint_match_score:
        raise BusinessRuleViolation("The fingerprint does not match the employee's registered fingerprints",
                                    code="fingerprint_mismatch",
                                    details={"score": body.fingerprint_score, "required": policy.fingerprint_match_score})


def _check_group_photo(db: Session, p: Principal, j: Journey, policy, body: AttendanceIn) -> None:
    """A capture recognised in one photograph of a crew. Allowed only where the division turned it on and
    only from whoever is answerable for the crew, because that is close to all it proves: not that this
    person was watched blinking at the camera, but that a named supervisor pointed the app at a group and
    it recognised them. The employee may not do this for their own attendance -- that would be a record
    with no second party to it at all."""
    if not policy.attendance_group_photo:
        raise BusinessRuleViolation("Group photo attendance is not enabled for this division", code="group_photo_not_allowed")
    if not (j.supervisor_id == p.id or p.has("attendance.review", j.division_id)):
        raise Forbidden("Only the journey supervisor or a reviewer may mark attendance from a group photo",
                        code="group_photo_not_authorized")
    # Where a face was recognised the distance is kept as evidence and still has to be within the
    # division's threshold; where the supervisor named the person themselves there is no distance to judge.
    if body.face_distance is not None:
        # A face recognised in the crew photo counts only if the app watched that face move in 3-D during
        # the preview (GroupPhotoCapture). A printed photo or a screen held up to the camera is flat and
        # never gets "passed", so the app does not send it -- this refuses a client that does anyway.
        if not (body.security and body.security.liveness == "passed"):
            raise BusinessRuleViolation("The face in the group photo was not verified as a live person",
                                        code="liveness_required")
        enrollment = db.get(FaceEnrollment, body.employee_id)
        if enrollment is None or body.face_model != enrollment.model:
            raise BusinessRuleViolation("The group photo match does not refer to this employee's registered face",
                                        code="face_not_verified")
        if body.face_distance > policy.face_match_threshold:
            raise BusinessRuleViolation("The group photo does not match the employee's registered face",
                                        code="face_mismatch",
                                        details={"distance": body.face_distance, "threshold": policy.face_match_threshold})


METHODS = {"face": ("face",), "fingerprint": ("fingerprint",), "both": ("face", "fingerprint")}


def methods_of(policy) -> tuple[str, ...]:
    """The attendance methods a division marks attendance by (policy attendance_methods)."""
    return METHODS.get(policy.attendance_methods, ("face",))


def _method_of(policy, body: AttendanceIn) -> str:
    """Which attendance a capture is. Older apps send no method: a fingerprint score makes it a fingerprint
    record -- except in a face-only division that still has the old "fingerprint as an alternative to the face"
    switch, where such a capture was, and still is, that division's face record."""
    if body.method:
        return body.method
    if body.fingerprint_score is None:
        return "face"
    if methods_of(policy) == ("face",) and policy.attendance_fingerprint_verification:
        return "face"
    return "fingerprint"


def _check_identity(db: Session, p: Principal, j: Journey, policy, body: AttendanceIn, method: str = "face") -> str | None:
    """How this capture proved who it is, when the division asks for proof at all.

    A fingerprint record is always proved by the scanner. A face record by the face (or a group photo), and --
    only for captures from older apps in a division with the old switch -- by a fingerprint offered instead.
    Returns "fingerprint", "face", "group_photo" or None (the division asks for neither).
    """
    if method == "fingerprint":
        if body.fingerprint_score is None:
            raise BusinessRuleViolation("A fingerprint attendance needs a fingerprint scan", code="fingerprint_not_verified")
        _check_fingerprint(db, policy, body)
        return "fingerprint"
    face_on = policy.attendance_face_verification
    # The legacy "fingerprint instead of face" switch applies only to face-only divisions; when face and
    # fingerprint are separate methods, a face attendance never requires a fingerprint scan.
    fingerprint_on = policy.attendance_fingerprint_verification and methods_of(policy) == ("face",)
    # Checked whenever the device claims it, even where the division asks for no proof, so the claim is
    # never recorded without the rules that go with it having been applied.
    if body.group_photo:
        _check_group_photo(db, p, j, policy, body)
        return "group_photo"
    if not face_on and not fingerprint_on:
        return None
    if fingerprint_on and body.fingerprint_score is not None:
        _check_fingerprint(db, policy, body)
        return "fingerprint"
    if face_on:
        _check_face(db, policy, body)
        return "face"
    raise BusinessRuleViolation("Fingerprint verification is required for attendance in this division",
                                code="fingerprint_not_verified")


def _payload_hash(body: AttendanceIn) -> str:
    """services.common.payload_hash, leaving out station_code when it is not sent: a capture queued by an app
    from before station-wise attendance hashes as it did then, so its retry is still recognised as a replay."""
    data = body.model_dump(mode="json")
    for late in ("station_code", "location_name", "method"):
        if data.get(late) is None:
            data.pop(late, None)
    raw = json.dumps(data, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(raw.encode()).hexdigest()


def _stage_of(j: Journey, stage: int) -> dict:
    stages = stages_of(j)
    if not 1 <= stage <= len(stages):
        raise BusinessRuleViolation(f"This journey has {len(stages)} attendance stages", code="stage_out_of_range",
                                    details={"stages": len(stages)})
    return stages[stage - 1]


def check_route(j: Journey, planned: dict, policy, body: AttendanceIn) -> dict | None:
    """Where the fix is against the stage's stretch of the route (services/route_window). Raises when the
    division blocks attendance outside it; None when the division does not check or the stage has no station."""
    if policy.attendance_route_check == "off" or not planned.get("station_code"):
        return None
    result = route_window.check(window_of(j, planned), body.latitude, body.longitude, body.gps_accuracy_m,
                                policy.attendance_route_tolerance_km)
    if policy.attendance_route_check == "block" and result["status"] not in ("inside", "unknown"):
        raise BusinessRuleViolation(outside_message(planned, result), code="outside_route_window",
                                    details={"stage": planned["stage"], **result})
    return result


def by_position(policy) -> bool:
    """Is the train's position judged at all? With the route check on "block", or with the division locking
    attendance by position; never with the route check "off"."""
    return policy.attendance_route_check != "off" and (
        policy.attendance_route_check == "block" or policy.attendance_lock_by == "position")


def _leg(s: dict) -> int:
    return s.get("leg") or 1


def current_leg(plan: list[dict], done: set[int], missed: set[int]) -> int:
    """Which way the train is going for one person: back (2) once the last going stage of a round trip is taken
    or missed (`missed` also holds the going stages whose return train has left, leg_over), or once a return
    stage is taken; else out (1). A station on both legs -- Ahmedabad at the start and at the end -- is judged
    only on the leg the train is on."""
    going = [s["stage"] for s in plan if _leg(s) == 1]
    if going and any(_leg(s) == 2 for s in plan) and (
            going[-1] in done or going[-1] in missed or any(_leg(s) == 2 and s["stage"] in done for s in plan)):
        return 2
    return 1


def closed_by_later(plan: list[dict], stage: int, done, policy) -> bool:
    """Has a later stage taken closed this one? The train has gone past it, so it cannot be back-filled. When the
    way back does not close the way out (policy attendance_return_closes_going off), only a later stage on the
    same leg does: a return station marked leaves the destination open."""
    legs = {s["stage"]: _leg(s) for s in plan}
    return any(d > stage and (returns_close_going(policy) or legs.get(d, 1) == legs.get(stage, 1)) for d in done)


def waits_for(plan_stage: dict, stage: int, plan: list[dict], policy) -> bool:
    """Does `stage` wait for the earlier `plan_stage` to be taken (stage order)? Always, unless the way back does
    not close the way out: then each leg keeps its own order."""
    if returns_close_going(policy):
        return True
    return _leg(plan_stage) == next((_leg(s) for s in plan if s["stage"] == stage), 1)


def train_position(j: Journey, plan: list[dict], policy, latitude, longitude, accuracy_m,
                   leg: int = 1) -> tuple[set[int], set[int]]:
    """(passed, ahead): the stages the train has already passed, and those it has not reached yet, judged by
    where this fix is on the route. The phone applies the same rule (src/utils/routeWindow.js trainPosition).

    Only a fix on an attendance station's own stretch is judged; a fix far off the route (another city) judges
    nothing. The furthest stretch the fix is on is where the train is: earlier stages it is no longer on are
    passed -- they lock like a missed one and the next opens, whatever the timetable says. Later stages are
    ahead; they stay locked until the train reaches them, but only when the division locks by position (with
    the timetable, the next stage opens in turn and the route check refuses it until the train is there).
    Stages without a stretch (legacy and numbered stages) are never judged."""
    if not by_position(policy) or latitude is None or longitude is None:
        return set(), set()
    results = []
    for s in plan:
        # Only the leg the train is on: going out and coming back pass the same places.
        window = window_of(j, s) if s.get("station_code") and s.get("leg", 1) == leg else None
        results.append(route_window.check(window, latitude, longitude, accuracy_m, policy.attendance_route_tolerance_km)
                       if window else None)
    inside = [i for i, r in enumerate(results) if r and r["status"] == "inside"]
    if not inside:
        return set(), set()
    here = inside[-1]
    passed = {s["stage"] for i, (s, r) in enumerate(zip(plan, results)) if i < here and r and r["status"] != "inside"}
    ahead = ({s["stage"] for i, (s, r) in enumerate(zip(plan, results))
              if (i > here and r) or s.get("leg", 1) > leg}
             if policy.attendance_lock_by == "position" else set())
    return passed, ahead


def outside_message(planned: dict, result: dict) -> str:
    """Why a fix is outside an attendance's stretch of route (the phone says the same: src/utils/routeWindow.js)."""
    start, end = planned.get("station_name") or planned["label"], planned.get("valid_until_name") or planned["label"]
    if result["status"] == "before":
        return f"This attendance opens at {start}. You are about {result['off_route_km']:g} km before it."
    if result["status"] == "after":
        return f"This attendance was open until {end}. You are about {result['off_route_km']:g} km past it."
    return (f"This attendance can be taken between {start} and {end}. You are about "
            f"{result['off_route_km']:g} km from the train's route there.")


def _may_submit_for(p: Principal, j: Journey, employee_id: uuid.UUID) -> bool:
    return employee_id == p.id or j.supervisor_id == p.id or p.has("attendance.review", j.division_id)


def create(db: Session, p: Principal, body: AttendanceIn, *, sync_op_id: uuid.UUID | None = None,
           commit: bool = True) -> tuple[Attendance, bool]:
    """Returns (record, replayed)."""
    digest = _payload_hash(body)
    if (existing := check_replay(db, Attendance, body.id, digest, "created_by_id", p.id)) is not None:
        return existing, True

    j = get_journey(db, p, body.journey_id, for_update=False)
    p.require("attendance.submit", j.division_id)
    policy = get_policy(db, j.division_id)
    check_capture_window(j, body.device_timestamp, policy.attendance_late_grace_days)
    if not is_allocated(db, j.id, body.employee_id):
        raise BusinessRuleViolation("Employee is not allocated to this journey", code="not_allocated")
    if not _may_submit_for(p, j, body.employee_id):
        raise Forbidden("Only the employee, the journey supervisor or a reviewer may record this attendance",
                        code="not_authorized_for_employee")

    planned = _stage_of(j, body.stage)
    # The device sends the station it showed. If the office changed this journey's stations after the device
    # last saw them, the capture is refused, not filed under a stage that now means another station.
    if body.station_code is not None and body.station_code.strip().upper() != (planned["station_code"] or ""):
        raise Conflict(f"This journey's attendance stations have changed: stage {body.stage} is now "
                       f"{planned['label']}. Reload the journey and capture again.", code="attendance_plan_changed",
                       details={"stage": body.stage, "station_code": planned["station_code"]})
    # Face and fingerprint are separate attendances when the division asks for both: each has its own
    # record per stage and its own order, so one never unlocks or blocks the other.
    method = _method_of(policy, body)
    if method not in methods_of(policy):
        raise BusinessRuleViolation(
            f"This division does not mark attendance by {method}", code="attendance_method_not_allowed",
            details={"method": method, "methods": list(methods_of(policy))})
    previous = {s for s in db.scalars(select(Attendance.stage).where(
        Attendance.journey_id == j.id, Attendance.employee_id == body.employee_id, Attendance.method == method))}
    if body.stage in previous:
        raise Conflict("Attendance already recorded for this stage", code="duplicate_attendance")
    # A later stage is already taken: the train has gone past this one, so it cannot be back-filled.
    if closed_by_later(stages_of(j), body.stage, previous, policy):
        raise BusinessRuleViolation("This attendance closed: a later stage has already been taken",
                                    code="stage_missed", details={"stage": body.stage})
    # Stages are taken in order, but a stage the train has already left no longer blocks the ones after it:
    # otherwise one attendance missed at the first station would make every later station unmarkable for the
    # rest of the journey. A missed stage cannot be back-filled either -- the train is gone.
    plan = stages_of(j)
    if stage_missed(j, planned, policy):
        raise BusinessRuleViolation(
            f"This attendance closed when the train left {planned.get('valid_until_name') or planned['label']}",
            code="stage_missed", details={"stage": body.stage})
    # The train's position locks a stage too: once it has passed a station's stretch, that attendance is gone
    # and the next one is open, whatever the timetable says.
    leg = current_leg(plan, previous, {s["stage"] for s in plan if stage_missed(j, s, policy) or leg_over(j, s)})
    passed, ahead = train_position(j, plan, policy, body.latitude, body.longitude, body.gps_accuracy_m, leg)
    if body.stage in passed:
        raise BusinessRuleViolation(
            f"The train has passed {planned.get('valid_until_name') or planned['label']}; this attendance is closed",
            code="stage_passed", details={"stage": body.stage})
    if body.stage in ahead:
        raise BusinessRuleViolation(
            f"The train has not reached {planned.get('station_name') or planned['label']} yet; this attendance opens there",
            code="stage_not_reached", details={"stage": body.stage})
    skipped = [s["stage"] for s in plan
               if s["stage"] < body.stage and s["stage"] not in previous and not stage_missed(j, s, policy)
               and s["stage"] not in passed and waits_for(s, body.stage, plan, policy)]
    if skipped:
        raise BusinessRuleViolation(f"Stage {skipped[-1]} must be recorded first", code="stage_order",
                                    details={"recorded_stages": sorted(previous), "pending_stages": skipped})

    verified_by = _check_identity(db, p, j, policy, body, method)
    # Liveness is a property of the face photo, so it is only asked of a capture verified by face. A photo
    # is still required whenever the face check is what proved identity.
    evidence = security.check_capture(db, p, policy, body, kind="attendance",
                                      liveness_required=verified_by == "face" and policy.face_liveness_required)
    route = check_route(j, planned, policy, body)
    if route and route["status"] not in ("inside", "unknown"):
        evidence["risk_flags"] = [*(evidence["risk_flags"] or []), "outside_route_window"]
    photo_id = media.claim(db, body.photo_media_id, MediaKind.ATTENDANCE_PHOTO,
                           j.division_id, p.id,
                           # A fingerprint attendance is taken at the scanner, not the camera: no photo.
                           required=method == "face" and (policy.attendance_photo_required or verified_by in ("face", "group_photo")),
                           label="Attendance photo")
    record = Attendance(**body.model_dump(exclude={"photo_media_id", "security", "gps_timestamp", "group_photo", "liveness_proof",
                                                   "station_code", "method"}), method=method,
                        station_code=planned["station_code"], stage_label=planned["label"], route_check=route,
                        **evidence, photo_media_id=photo_id, division_id=j.division_id, identified_by=verified_by,
                        created_by_id=p.id, payload_hash=digest, sync_op_id=sync_op_id,
                        # Approved on arrival: nobody verifies or rejects attendance (verified_by_id stays empty).
                        verification_status=VerificationStatus.VERIFIED, verified_at=utcnow())
    db.add(record)
    try:
        db.flush()
    except IntegrityError as exc:
        raise Conflict("Attendance already recorded for this stage or photo already used",
                       code="duplicate_attendance") from exc
    audit(db, actor_id=p.id, action="attendance.create", entity=record, division_id=j.division_id,
          changes={"employee_id": body.employee_id, "stage": body.stage, "method": method, "station": planned["station_code"],
                   "group": body.group_submission_id})
    if commit:
        db.commit()
    return record, False


def create_group(db: Session, p: Principal, body: GroupAttendanceIn) -> list[dict]:
    """Supervisor records attendance for several staff from one capture. Stage progression is per
    employee: each member is recorded at their own stage (the member's, else the group's, else that
    employee's next pending stage), never one stage forced on everyone. Each member succeeds or fails
    independently; create() still refuses skipped and duplicate stages."""
    results = []
    for m in body.members:
        stage = m.stage or body.stage or _member_stage(db, body.journey_id, m.id, m.employee_id)
        if stage is None:
            results.append(dict(id=m.id, employee_id=m.employee_id, outcome="rejected",
                                error={"code": "attendance_complete", "message": "Every attendance stage is already recorded"}))
            continue
        item = AttendanceIn(id=m.id, journey_id=body.journey_id, employee_id=m.employee_id, stage=stage,
                            station_code=m.station_code,
                            photo_media_id=m.photo_media_id, group_submission_id=body.group_submission_id,
                            face_distance=m.face_distance, face_model=m.face_model,
                            fingerprint_score=m.fingerprint_score, fingerprint_matcher=m.fingerprint_matcher,
                            fingerprint_finger=m.fingerprint_finger, group_photo=m.group_photo,
                            device_timestamp=body.device_timestamp, latitude=body.latitude, longitude=body.longitude,
                            gps_accuracy_m=body.gps_accuracy_m, location_name=body.location_name, gps_timestamp=body.gps_timestamp,
                            security=body.security.model_copy(update={"liveness": m.liveness}) if body.security else None)
        savepoint = db.begin_nested()
        try:
            record, replayed = create(db, p, item, commit=False)
            savepoint.commit()
            results.append(dict(id=m.id, employee_id=m.employee_id, outcome="replayed" if replayed else "created", record=record))
        except AppError as exc:
            savepoint.rollback()
            results.append(dict(id=m.id, employee_id=m.employee_id, outcome="rejected",
                                error={"code": exc.code, "message": exc.message}))
    db.commit()
    return results


def next_stage(db: Session, journey_id: uuid.UUID, employee_id: uuid.UUID, method: str = "face") -> int | None:
    """The employee's first stage not yet recorded by `method` on this journey, or None when all of them are.
    A group photo is a face attendance."""
    j = db.get(Journey, journey_id)
    done = set(db.scalars(select(Attendance.stage).where(
        Attendance.journey_id == journey_id, Attendance.employee_id == employee_id, Attendance.method == method)))
    return next((s["stage"] for s in stages_of(j) if s["stage"] not in done), None) if j else None


def _member_stage(db: Session, journey_id: uuid.UUID, record_id: uuid.UUID, employee_id: uuid.UUID) -> int | None:
    # A retried submission keeps the stage its first delivery was recorded at, so it replays instead of
    # being mistaken for a capture of the following stage.
    existing = db.get(Attendance, record_id)
    if existing is not None and existing.employee_id == employee_id:
        return int(existing.stage)
    return next_stage(db, journey_id, employee_id)


def review(db: Session, p: Principal, attendance_id: uuid.UUID, body: ReviewIn) -> Attendance:
    record = get_or_404(db, Attendance, attendance_id, "Attendance")
    p.require("attendance.review", record.division_id)
    if record.created_by_id == p.id:
        raise Forbidden("You cannot review attendance you recorded", code="self_review")
    audit(db, actor_id=p.id, action="attendance.review", entity=record, division_id=record.division_id,
          changes={"status": {"from": record.verification_status, "to": body.status}, "remarks": body.remarks})
    record.verification_status = VerificationStatus(body.status)
    record.verified_by_id = p.id
    record.verified_at = utcnow()
    record.review_remarks = body.remarks
    db.commit()
    return record


def delete(db: Session, p: Principal, attendance_id: uuid.UUID) -> dict:
    """Removes an attendance taken by mistake (wrong person, wrong stage, wrong photo): its stage opens again to
    be retaken. The record is kept in the audit log; its photo stays in media storage."""
    record = db.get(Attendance, attendance_id)
    if record is None or not _readable(db, p, record):
        raise NotFound("Attendance not found")
    p.require("attendance.delete", record.division_id)
    audit(db, actor_id=p.id, action="attendance.delete", entity=record, division_id=record.division_id,
          changes={"journey_id": str(record.journey_id), "employee_id": str(record.employee_id), "stage": record.stage,
                   "stage_label": record.stage_label, "station_code": record.station_code, "method": record.method,
                   "created_by_id": str(record.created_by_id),
                   "device_timestamp": record.device_timestamp.isoformat() if record.device_timestamp else None,
                   "latitude": record.latitude, "longitude": record.longitude,
                   "location_name": record.location_name,
                   "photo_media_id": str(record.photo_media_id) if record.photo_media_id else None,
                   "group_submission_id": str(record.group_submission_id) if record.group_submission_id else None})
    db.delete(record)
    db.commit()
    return dict(id=str(attendance_id), deleted=True)


def get(db: Session, p: Principal, attendance_id: uuid.UUID) -> Attendance:
    record = db.get(Attendance, attendance_id)
    if record is None or not _readable(db, p, record):
        raise NotFound("Attendance not found")
    return record


def _readable(db: Session, p: Principal, record: Attendance) -> bool:
    if not p.has("attendance.read", record.division_id):
        return False
    if p.has("journeys.read_all", record.division_id) or record.employee_id == p.id or record.created_by_id == p.id:
        return True
    return db.get(Journey, record.journey_id).supervisor_id == p.id


def list_records(db: Session, p: Principal, params: PageParams, *, journey_id, employee_id, stage, date_from, date_to,
                 verification_status):
    divisions = p.require_any_division("attendance.read")
    full = [d for d in divisions if p.has("journeys.read_all", d)]
    stmt = select(Attendance).join(Journey, Journey.id == Attendance.journey_id).where(
        Attendance.division_id.in_(divisions),
        or_(Attendance.division_id.in_(full), Attendance.employee_id == p.id, Attendance.created_by_id == p.id,
            Journey.supervisor_id == p.id),
    )
    for col, val in ((Attendance.journey_id, journey_id), (Attendance.employee_id, employee_id), (Attendance.stage, stage),
                     (Attendance.verification_status, verification_status)):
        if val is not None:
            stmt = stmt.where(col == val)
    if date_from:
        stmt = stmt.where(Attendance.device_timestamp >= date_from)
    if date_to:
        stmt = stmt.where(Attendance.device_timestamp < date_to)
    return paginate(db, stmt.order_by(Attendance.device_timestamp.desc(), Attendance.id), params)


def refresh_route(db: Session, p: Principal, journey_id: uuid.UUID, provider) -> dict:
    """Re-read this journey's train timetable when the attendance screen opens, so a route changed under the
    crew is picked up before they capture against the old one (services/timetable.refresh_for_journey, which
    throttles the read and never raises)."""
    from app.services import timetable

    j = get_journey(db, p, journey_id)
    p.require("attendance.read", j.division_id)
    return timetable.refresh_for_journey(db, provider, j)


def journey_status(db: Session, p: Principal, journey_id: uuid.UUID) -> list[dict]:
    j = get_journey(db, p, journey_id)
    p.require("attendance.read", j.division_id)
    allocations = db.scalars(select(StaffAllocation).where(
        StaffAllocation.journey_id == j.id, StaffAllocation.removed_at.is_(None)).order_by(STAFF_ORDER)).unique().all()
    taken: dict[tuple[uuid.UUID, str], dict[int, uuid.UUID]] = {}
    for att_id, emp, stage, method in db.execute(select(Attendance.id, Attendance.employee_id, Attendance.stage, Attendance.method)
                                                 .where(Attendance.journey_id == j.id)):
        taken.setdefault((emp, method), {})[stage] = att_id
    plan = stages_of(j)
    # A stage the train has already left is missed, not still to come: it locks, and the one after it opens
    # (services/trains.stage_missed). Judged per journey, not per employee, since the timetable is the same
    # for everyone on board.
    policy = get_policy(db, j.division_id)
    missed = {s["stage"] for s in plan if stage_missed(j, s, policy)}
    methods = methods_of(policy)

    # Once the journey's last day is over, nothing still open can be taken.
    if today_ist(utcnow()) > j.end_date:
        missed = {s["stage"] for s in plan}

    def track(done: dict[int, uuid.UUID]) -> tuple[list[dict], bool]:
        # A stage before the last one taken is gone too: the train has passed it.
        gone = missed | {s["stage"] for s in plan if closed_by_later(plan, s["stage"], done, policy)}
        open_ = [s for s in plan if s["stage"] not in done and s["stage"] not in gone]
        # The first stage still open is next -- on each leg, when the two legs are judged apart.
        nxt = ({open_[0]["stage"]} if open_ else set()) if returns_close_going(policy) else \
            {min(s["stage"] for s in open_ if _leg(s) == leg) for leg in {_leg(s) for s in open_}}
        cells = [dict({k: v for k, v in s.items() if k != "window"},
                      status="taken" if s["stage"] in done
                      else "missed" if s["stage"] in gone
                      else "next" if s["stage"] in nxt else "locked",
                      attendance_id=done.get(s["stage"])) for s in plan]
        return cells, not nxt

    out = []
    for a in allocations:
        # `stages` is the face attendance (what every app version reads); `fingerprint_stages` the
        # fingerprint one. Each is its own timeline: a face opens the next face, a fingerprint the next one.
        face, face_done = track(taken.get((a.user_id, "face"), {}))
        finger, finger_done = track(taken.get((a.user_id, "fingerprint"), {}))
        complete = ("face" not in methods or face_done) and ("fingerprint" not in methods or finger_done)
        out.append(dict(employee_id=a.user_id, name=a.user.name, emp_id=a.user.emp_id, role_id=a.role_id,
                        methods=list(methods), stages=face, fingerprint_stages=finger, completed=complete))
    return out
