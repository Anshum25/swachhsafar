"""Row-level reports laid out like the paper work statements the railway asks for: the inspection list, the
PSI work statement, the attendance summary and the journey report. Each is filtered by period and, optionally,
one train (a journey matches when the train is its outbound or its return train). Read-only."""

import uuid
from collections import defaultdict
from datetime import date

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, aliased, selectinload

from app.errors import BusinessRuleViolation, NotFound
from app.models import (
    Attendance,
    Inspection,
    InventoryItem,
    InventoryTransaction,
    InventoryTxnType,
    Journey,
    JourneyCoach,
    JourneyFeedbackTarget,
    JourneyStatus,
    PassengerFeedback,
    PassengerFeedbackRating,
    PassengerFeedbackStatus,
    RoleId,
    StaffAllocation,
    Train,
    User,
)
from app.security.catalog import SUPERVISOR_ROLES
from app.security.principal import Principal
from app.services.feedback_plan import per_direction, report_columns
from app.services.inspections import inspection_days
from app.services.reports import COUNTED, _divisions, _journeys_in, _psi_banks, _psi_mixed, _psi_weights, _range, rating_value
from app.services.trains import stages_of

MAX_JOURNEYS = 400
MAX_INSPECTIONS = 5000


def _journeys(db: Session, p: Principal, rights: tuple[str, ...], division_id, date_from: date, date_to: date,
              train_id: uuid.UUID | None, journey_id: uuid.UUID | None = None, plan: bool = False) -> list[Journey]:
    # plan: with each journey's legs and feedback targets, which feedback_plan.report_columns reads
    load = (selectinload(Journey.legs), selectinload(Journey.feedback_targets)) if plan else ()
    divisions = _divisions(p, division_id, *rights)
    _range(date_from, date_to)
    if journey_id is not None:
        # One journey, whatever the period: the journey filter picks it out directly.
        stmt = select(Journey).options(*load).where(Journey.id == journey_id, Journey.division_id.in_(divisions))
        return list(db.scalars(stmt).unique().all())
    stmt = select(Journey).options(*load).where(_journeys_in(divisions, date_from, date_to), Journey.status != JourneyStatus.CANCELLED)
    if train_id is not None:
        stmt = stmt.where(or_(Journey.train_id == train_id, Journey.linked_train_id == train_id))
    rows = db.scalars(stmt.order_by(Journey.journey_date, Journey.id).limit(MAX_JOURNEYS + 1)).unique().all()
    if len(rows) > MAX_JOURNEYS:
        raise BusinessRuleViolation(f"More than {MAX_JOURNEYS} journeys in this period; choose a train or a shorter period",
                                    code="too_many_journeys")
    return list(rows)


def _train_label(j: Journey) -> str:
    nos = [j.train.train_no] + ([j.linked_train.train_no] if j.linked_train is not None else [])
    return " - ".join(nos)


def _train_name(j: Journey) -> str:
    return j.train.name


def _coach_split(coaches) -> tuple[int, int]:
    ac = sum(1 for c in coaches if getattr(c.classification, "value", c.classification) == "AC")
    return ac, len(coaches) - ac


def _staff(db: Session, journey_ids) -> dict:
    """journey_id -> [(user_id, name, emp_id, role_id, photo_media_id)] of staff currently allocated, EHK first."""
    out = defaultdict(list)
    if not journey_ids:
        return out
    rows = db.execute(select(StaffAllocation.journey_id, User.id, User.name, User.emp_id, StaffAllocation.role_id,
                             User.photo_media_id)
                      .join(User, User.id == StaffAllocation.user_id)
                      .where(StaffAllocation.journey_id.in_(journey_ids), StaffAllocation.removed_at.is_(None))
                      .order_by(StaffAllocation.created_at)).all()
    for jid, uid, name, emp, role, photo in rows:
        out[jid].append((uid, name, emp, int(role), photo))
    for jid in out:
        out[jid].sort(key=lambda s: 0 if s[3] in SUPERVISOR_ROLES else 1)
    return out


def _required_inspections(j: Journey, coaches: int) -> int:
    phases = int(j.before_inspection_enabled) + int(j.after_inspection_enabled)
    return coaches * inspection_days(j) * j.inspection_rounds_per_day * phases


def _train_filter_label(db: Session, train_id) -> dict | None:
    t = db.get(Train, train_id) if train_id else None
    return dict(id=t.id, train_no=t.train_no, name=t.name) if t else None


# ---- inspection list ---------------------------------------------------------------------------------------


def inspection_list(db: Session, p: Principal, *, division_id, date_from: date, date_to: date,
                    train_id: uuid.UUID | None, journey_id: uuid.UUID | None = None) -> dict:
    divisions = _divisions(p, division_id, "reports.inspection_list", "reports.journey_full")
    start, end = _range(date_from, date_to)
    author = aliased(User)
    stmt = (select(Inspection.id, Inspection.device_timestamp, Train.train_no, Train.name, Journey.journey_date,
                   Inspection.coach_code, Inspection.comments, Inspection.phase, Inspection.day, Inspection.round,
                   Inspection.photo_media_id, Inspection.video_media_id, author.name, Inspection.verification_status,
                   Inspection.latitude, Inspection.longitude, Inspection.location_name, Inspection.journey_id)
            .join(Journey, Journey.id == Inspection.journey_id).join(Train, Train.id == Journey.train_id)
            .join(author, author.id == Inspection.created_by_id)
            .where(Inspection.division_id.in_(divisions)))
    if journey_id is not None:
        stmt = stmt.where(Inspection.journey_id == journey_id)
    else:
        stmt = stmt.where(Inspection.device_timestamp >= start, Inspection.device_timestamp < end)
    if train_id is not None:
        stmt = stmt.where(or_(Journey.train_id == train_id, Journey.linked_train_id == train_id))
    rows = db.execute(stmt.order_by(Inspection.device_timestamp.desc()).limit(MAX_INSPECTIONS + 1)).all()
    items = [dict(id=r[0], at=r[1], train_no=r[2], train_name=r[3], journey_date=r[4], coach_code=r[5], comments=r[6],
                  phase=getattr(r[7], "value", r[7]), day=r[8], round=r[9], photo_media_id=r[10], video_media_id=r[11],
                  inspector=r[12], verification_status=getattr(r[13], "value", r[13]), latitude=r[14], longitude=r[15],
                  location_name=r[16], journey_id=r[17])
             for r in rows[:MAX_INSPECTIONS]]
    # The journeys these inspections belong to, for the coach x day x before/after photo sheet: both train
    # numbers, the dates, the grid's columns (journey days, or round columns; Before and / or After in each) and the
    # coaches in rake order.
    journeys = []
    ids = list(dict.fromkeys(i["journey_id"] for i in items))
    for j in sorted(db.scalars(select(Journey).where(Journey.id.in_(ids))).unique().all() if ids else [],
                    key=lambda j: (j.journey_date, str(j.id))):
        journeys.append(dict(
            id=j.id, train_no=j.train.train_no, train_name=j.train.name,
            linked_train_no=j.linked_train.train_no if j.linked_train is not None else None,
            linked_train_name=j.linked_train.name if j.linked_train is not None else None,
            journey_date=j.journey_date, end_date=j.end_date, days=inspection_days(j), inspection_columns=j.inspection_columns,
            before_inspection_enabled=j.before_inspection_enabled, after_inspection_enabled=j.after_inspection_enabled,
            coaches=[c.code for c in sorted(j.coaches, key=lambda c: c.position)]))
    return dict(train=_train_filter_label(db, train_id), truncated=len(rows) > MAX_INSPECTIONS, items=items, journeys=journeys)


# ---- PSI work statement ------------------------------------------------------------------------------------


def psi_statement(db: Session, p: Principal, *, division_id, date_from: date, date_to: date,
                  train_id: uuid.UUID | None, bank_id: uuid.UUID | None, journey_id: uuid.UUID | None = None) -> dict:
    """Per journey and coach: the PSI of each feedback asked for (D1, D2, ... as on the passenger feedback sheet:
    feedback_plan.report_columns) and their average over all of them: one not taken counts as 0, so one feedback at
    100 where 4 are asked for is 25. A column with several feedbacks shows their average and each counts in the
    coach's average, which is divided by the number of feedbacks once there are more than columns (the sheet's
    Total; never above 100).
    PSI = sum(w * (avg - min) / (max - min)) / sum(w) * 100 over the bank's questions, as in the PSI report; when
    feedback was collected with several banks, each bank's PSI is combined by its number of forms."""
    divisions = _divisions(p, division_id, "reports.psi_statement", "reports.journey_full")
    journeys = _journeys(db, p, ("reports.psi_statement", "reports.journey_full"), division_id, date_from, date_to, train_id, journey_id, plan=True)
    banks = _psi_banks(db, divisions, bank_id)  # each form is scored with the bank it was filled with
    ids = [j.id for j in journeys]
    staff = _staff(db, ids)
    # Every completed feedback has its column, whatever the bank asked for; each journey its number of columns.
    scope = (PassengerFeedback.journey_id.in_(ids), PassengerFeedback.status == PassengerFeedbackStatus.COMPLETED)
    taken = defaultdict(list)
    if ids:
        for f in db.execute(select(PassengerFeedback.id, PassengerFeedback.journey_id, PassengerFeedback.coach_code,
                                   PassengerFeedback.journey_day, PassengerFeedback.direction, PassengerFeedback.bank_id,
                                   PassengerFeedback.device_timestamp).where(*scope)):
            taken[f.journey_id].append(f)
    length, at = {}, {}  # journey -> columns; feedback -> (journey, coach, column, bank)
    for j in journeys:
        length[j.id], column = report_columns(j, taken[j.id], per_direction(j.train))
        at.update({f.id: (j.id, f.coach_code, column[f.id], f.bank_id) for f in taken[j.id]})
    # (journey, coach, column, bank, question) -> (sum, count); (journey, coach, column, bank) -> forms
    sums, forms = {}, defaultdict(int)
    for key in at.values():
        if key[3] in banks:
            forms[key] += 1
    if forms:
        for fid, qid, value in db.execute(
                select(PassengerFeedbackRating.feedback_id, PassengerFeedbackRating.question_id, PassengerFeedbackRating.value)
                .join(PassengerFeedback, PassengerFeedback.id == PassengerFeedbackRating.feedback_id)
                .where(*scope, PassengerFeedback.bank_id.in_(list(banks)))):
            if fid not in at:
                continue  # completed between the two reads
            key = (*at[fid], qid)
            total, count = sums.get(key, (0.0, 0))
            if value is not None:
                total += float(rating_value(banks[key[3]][0], value))
            sums[key] = (total, count + 1)

    def bank_psi(bid, acc: dict) -> float | None:
        # acc: question -> [sum, count]; weights are equal when the bank's are not all set
        bank, weights, span = banks[bid]
        num = den = 0.0
        for qid, (total, n) in acc.items():
            if n and qid in weights and span:
                num += weights[qid] * ((total / n) - bank.scale_min) / span
                den += weights[qid]
        return 100 * num / den if den else None

    def psi(cell: dict) -> tuple[float | None, int]:
        # cell: bank -> {"forms": n, "q": question -> [sum, count]}; returns the PSI and the forms it is made of
        parts = [(bank_psi(bid, c["q"]), c["forms"]) for bid, c in cell.items()]
        return _psi_mixed(parts), sum(n for score, n in parts if score is not None)

    by_journey = defaultdict(lambda: defaultdict(lambda: defaultdict(
        lambda: {"forms": 0, "q": defaultdict(lambda: [0.0, 0])})))
    for (jid, coach, day, bid, qid), (total, n) in sums.items():
        cell = by_journey[jid][(coach, day)][bid]["q"][qid]
        cell[0] += total
        cell[1] += n
    for (jid, coach, day, bid), n in forms.items():
        cell = by_journey[jid].get((coach, day))
        if cell is not None and bid in cell:
            cell[bid]["forms"] += n
    # The statement has the columns of its longest journey.
    columns = [str(d) for d in range(1, max(length.values(), default=1) + 1)]

    out = []
    for j in journeys:
        coaches = sorted(j.coaches, key=lambda c: c.position)
        ac, nac = _coach_split(coaches)
        rows = []
        for i, c in enumerate(coaches, 1):
            values = {d: psi(by_journey[j.id].get((c.code, d), {})) for d in range(1, length[j.id] + 1)}
            present = [(v, n) for v, n in values.values() if v is not None]
            slots = max(length[j.id], sum(n for _, n in present))
            rows.append(dict(sr=i, coach_code=c.code, classification=getattr(c.classification, "value", c.classification),
                             psi={str(d): round(v, 2) if v is not None else None for d, (v, _) in values.items()},
                             average=round(sum(v * n for v, n in present) / slots, 2) if present else None))
        janitors = sum(1 for s in staff.get(j.id, []) if s[3] not in SUPERVISOR_ROLES)
        out.append(dict(journey_id=j.id, journey_date=j.journey_date, end_date=j.end_date, train=_train_label(j),
                        train_name=_train_name(j), ac=ac, nac=nac, target_janitors=janitors, coaches=rows))
    return dict(train=_train_filter_label(db, train_id), bank_id=next(iter(banks)) if len(banks) == 1 else None,
                days=columns, directions=columns, journeys=out)  # directions: the columns, as older apps read them


# ---- attendance summary ------------------------------------------------------------------------------------

# What each person does on the journey, as the report names it: the Supervisor stays "EHK".
STAFF_ROLE_LABEL = {RoleId.SUPERVISOR: "EHK", RoleId.ACCA_SUPERVISOR: "ACCA-CUM-Supervisor", RoleId.JANITOR: "Janitor",
                    RoleId.ACCA: "ACCA"}


def attendance_summary(db: Session, p: Principal, *, division_id, date_from: date, date_to: date,
                       train_id: uuid.UUID | None, journey_id: uuid.UUID | None = None) -> dict:
    """Per journey: every allocated staff member (EHK first, then G1, G2, ...) and whether they marked each
    attendance stage of the journey."""
    journeys = _journeys(db, p, ("reports.attendance_summary", "reports.journey_full"), division_id, date_from, date_to, train_id, journey_id)
    ids = [j.id for j in journeys]
    staff = _staff(db, ids)
    marked = defaultdict(set)
    # (journey, employee, stage) -> the attendance photo with where and when it was taken (geo-tagged photo)
    photos: dict[tuple, dict] = {}
    if ids:
        for jid, emp, stage, photo, lat, lng, at, place, method in db.execute(
                select(Attendance.journey_id, Attendance.employee_id, Attendance.stage, Attendance.photo_media_id,
                       Attendance.latitude, Attendance.longitude, Attendance.device_timestamp, Attendance.location_name,
                       Attendance.method)
                .where(Attendance.journey_id.in_(ids)).order_by(Attendance.device_timestamp)):
            marked[(jid, emp)].add(int(stage))
            key = (jid, emp, int(stage))
            if key not in photos or (photo and not photos[key]["media_id"]):
                photos[key] = dict(media_id=photo, latitude=lat, longitude=lng, at=at, location_name=place, method=method)
    out = []
    for j in journeys:
        stages = [dict(stage=int(s["stage"]), label=s.get("label") or f"Stage {s['stage']}",
                       station_code=s.get("station_code")) for s in stages_of(j)]
        people, g = [], 0
        for uid, name, emp, role, photo in staff.get(j.id, []):
            if role in SUPERVISOR_ROLES:
                slot = "EHK"
            else:
                g += 1
                slot = f"G{g}"
            done = marked.get((j.id, uid), set())
            # slot (EHK, G1, G2, ...) is kept for older apps; the report shows the role.
            people.append(dict(slot=slot, role_id=role, role=STAFF_ROLE_LABEL.get(role, "Staff"), user_id=uid, name=name, emp_id=emp,
                               photo_media_id=photo,  # the employee's profile photo, shown under their name
                               stages=[s["stage"] in done for s in stages],
                               photos=[photos.get((j.id, uid, s["stage"])) for s in stages],  # {media_id, latitude, longitude, at}
                               present=bool(done), complete=all(s["stage"] in done for s in stages)))
        out.append(dict(journey_id=j.id, journey_date=j.journey_date, end_date=j.end_date, train=_train_label(j),
                        train_name=_train_name(j), days=j.duration_days, target=len(people),
                        # Present: staff who marked every scheduled stage of the journey (all of them, not just one).
                        present=sum(1 for x in people if x["complete"]), stages=stages, staff=people))
    return dict(train=_train_filter_label(db, train_id), journeys=out)


# ---- journey report ----------------------------------------------------------------------------------------


def journey_report(db: Session, p: Principal, *, division_id, date_from: date, date_to: date,
                   train_id: uuid.UUID | None, journey_id: uuid.UUID | None = None) -> dict:
    """Per journey: coaches (AC | non-AC), staff, and done | expected for attendance, passenger feedback and
    inspections. Expected attendance is staff x stages; feedback is the Train Master target of the journey."""
    journeys = _journeys(db, p, ("reports.journey_summary", "reports.journey_full"), division_id, date_from, date_to, train_id, journey_id)
    ids = [j.id for j in journeys]
    staff = _staff(db, ids)

    def per_journey(stmt):
        return dict(db.execute(stmt).all()) if ids else {}

    att = defaultdict(int)
    if ids:
        for jid, _emp, _stage in db.execute(select(Attendance.journey_id, Attendance.employee_id, Attendance.stage)
                                            .where(Attendance.journey_id.in_(ids)).distinct()):
            att[jid] += 1
    fb = per_journey(select(PassengerFeedback.journey_id, func.count())
                     .where(PassengerFeedback.journey_id.in_(ids), PassengerFeedback.status.in_(COUNTED))
                     .group_by(PassengerFeedback.journey_id))
    fb_target = per_journey(select(JourneyFeedbackTarget.journey_id, func.sum(JourneyFeedbackTarget.required))
                            .where(JourneyFeedbackTarget.journey_id.in_(ids)).group_by(JourneyFeedbackTarget.journey_id))
    insp = per_journey(select(Inspection.journey_id, func.count()).where(Inspection.journey_id.in_(ids))
                       .group_by(Inspection.journey_id))
    out = []
    for i, j in enumerate(sorted(journeys, key=lambda x: x.journey_date, reverse=True), 1):
        coaches = list(j.coaches)
        ac, nac = _coach_split(coaches)
        n_staff = len(staff.get(j.id, []))
        out.append(dict(sr=i, journey_id=j.id, train_id=j.train_id, train=_train_label(j), train_name=_train_name(j), ac=ac, nac=nac,
                        journey_date=j.journey_date, end_date=j.end_date, staff=n_staff,
                        attendance_done=int(att.get(j.id, 0)), attendance_expected=n_staff * len(stages_of(j)),
                        feedback_done=int(fb.get(j.id, 0)),
                        feedback_target=int(fb_target[j.id]) if fb_target.get(j.id) is not None else None,
                        inspections_done=int(insp.get(j.id, 0)), inspections_required=_required_inspections(j, len(coaches))))
    return dict(train=_train_filter_label(db, train_id), journeys=out)


# ---- live board of running journeys (dashboard) ------------------------------------------------------------

MAX_ACTIVE = 300


def active_board(db: Session, p: Principal, *, division_id) -> dict:
    """Every journey running today (India date) with its progress so far: staff, attendance (done | expected and
    marked today), passenger feedback (done | Train Master target, today), inspections (done | required) and
    the journey's PSI. Read-only; a Super Admin with no division sees every office in scope."""
    from app.services.journeys import journey_day_for, state_clause
    from app.models import JourneyState, QuestionBank
    from app.services.reports import _psi
    from app.sqlcompat import ist_date_text
    from app.timeutil import today_ist

    divisions = _divisions(p, division_id, "dashboard.read") if (division_id or not p.is_super_admin) \
        else p.scope_divisions()
    today = today_ist()
    journeys = list(db.scalars(select(Journey).where(Journey.division_id.in_(divisions),
                                                     state_clause(JourneyState.ACTIVE, today))
                               .order_by(Journey.journey_date, Journey.id).limit(MAX_ACTIVE)).unique().all())
    ids = [j.id for j in journeys]
    staff = _staff(db, ids)

    def per_journey(stmt):
        return dict(db.execute(stmt).all()) if ids else {}

    att, att_today = defaultdict(int), defaultdict(set)
    if ids:
        day = ist_date_text(db, Attendance.device_timestamp)
        for jid, emp, stage, d in db.execute(select(Attendance.journey_id, Attendance.employee_id, Attendance.stage, day)
                                             .where(Attendance.journey_id.in_(ids)).distinct()):
            att[(jid, emp, int(stage))] = 1
            if d == today.isoformat():
                att_today[jid].add(emp)
    att_done = defaultdict(int)
    for (jid, _e, _s) in att:
        att_done[jid] += 1
    fb = per_journey(select(PassengerFeedback.journey_id, func.count())
                     .where(PassengerFeedback.journey_id.in_(ids), PassengerFeedback.status.in_(COUNTED))
                     .group_by(PassengerFeedback.journey_id))
    fb_day = ist_date_text(db, PassengerFeedback.server_timestamp)
    fb_today = per_journey(select(PassengerFeedback.journey_id, func.count())
                           .where(PassengerFeedback.journey_id.in_(ids), PassengerFeedback.status.in_(COUNTED),
                                  fb_day == today.isoformat())
                           .group_by(PassengerFeedback.journey_id))
    fb_target = per_journey(select(JourneyFeedbackTarget.journey_id, func.sum(JourneyFeedbackTarget.required))
                            .where(JourneyFeedbackTarget.journey_id.in_(ids)).group_by(JourneyFeedbackTarget.journey_id))
    insp = per_journey(select(Inspection.journey_id, func.count()).where(Inspection.journey_id.in_(ids))
                       .group_by(Inspection.journey_id))
    # PSI per journey, each feedback scored against its own question bank
    # Counted per rating value so that each bank's face scores (rating_value) can be applied.
    counts = defaultdict(lambda: defaultdict(list))
    if ids:
        for jid, bank_id, qid, value, n in db.execute(
                select(PassengerFeedback.journey_id, PassengerFeedback.bank_id, PassengerFeedbackRating.question_id,
                       PassengerFeedbackRating.value, func.count())
                .join(PassengerFeedback, PassengerFeedback.id == PassengerFeedbackRating.feedback_id)
                .where(PassengerFeedback.journey_id.in_(ids), PassengerFeedback.status == PassengerFeedbackStatus.COMPLETED,
                       PassengerFeedbackRating.value.is_not(None))
                .group_by(PassengerFeedback.journey_id, PassengerFeedback.bank_id, PassengerFeedbackRating.question_id,
                          PassengerFeedbackRating.value)):
            counts[(jid, bank_id)][qid].append((value, n))
    banks = {b.id: b for b in db.scalars(select(QuestionBank).where(
        QuestionBank.id.in_({b for _, b in counts}))).all()} if counts else {}
    averages = {key: {qid: sum(rating_value(banks.get(key[1]), v) * n for v, n in vals) / sum(n for _, n in vals)
                      for qid, vals in per.items()} for key, per in counts.items()}
    psi = defaultdict(list)
    for (jid, bank_id), avgs in averages.items():
        bank = banks.get(bank_id)
        if bank is None:
            continue
        score = _psi(_psi_weights(bank)[0], avgs, float(bank.scale_min), float(bank.scale_max - bank.scale_min))
        if score is not None:
            psi[jid].append(score)

    out = []
    for j in journeys:
        coaches = list(j.coaches)
        ac, nac = _coach_split(coaches)
        people = staff.get(j.id, [])
        ehk = next((s for s in people if s[3] in SUPERVISOR_ROLES), None)
        scores = psi.get(j.id)
        out.append(dict(
            journey_id=j.id, train_id=j.train_id, train=_train_label(j), train_name=_train_name(j),
            journey_date=j.journey_date, end_date=j.end_date, day=journey_day_for(j, today), days=j.duration_days,
            coaches=len(coaches), ac=ac, nac=nac, staff=len(people), ehk=ehk[1] if ehk else None,
            present_today=len(att_today.get(j.id, set())),
            attendance_done=att_done.get(j.id, 0), attendance_expected=len(people) * len(stages_of(j)),
            feedback_done=int(fb.get(j.id, 0)), feedback_today=int(fb_today.get(j.id, 0)),
            feedback_target=int(fb_target[j.id]) if fb_target.get(j.id) is not None else None,
            inspections_done=int(insp.get(j.id, 0)), inspections_required=_required_inspections(j, len(coaches)),
            psi=round(sum(scores) / len(scores), 2) if scores else None))
    return dict(date=today, truncated=len(journeys) >= MAX_ACTIVE, journeys=out)


# The feedback sheets also make the Feedback forms (official format) report, which prints each feedback on the
# railway's paper form (pages/ops/feedbackForms.js).
FEEDBACK_SHEET_RIGHTS = ("reports.passenger_feedback", "reports.journey_full", "reports.feedback_forms")
RAILWAY_SHEET_RIGHTS = ("reports.railway_feedback", "reports.journey_full", "reports.feedback_forms")


def feedback_sheets(db: Session, p: Principal, *, division_id, date_from: date, date_to: date,
                    train_id: uuid.UUID | None = None, journey_id: uuid.UUID | None = None) -> list[dict]:
    """Passenger feedback sheets (reports.feedback_sheet) for the journeys the report filters pick out -- one
    journey, a train's, or every journey of the period -- keeping only those with completed feedback."""
    from app.services.reports import feedback_sheet
    out = []
    for j in _journeys(db, p, FEEDBACK_SHEET_RIGHTS, division_id, date_from, date_to, train_id, journey_id):
        try:
            sheet = feedback_sheet(db, p, journey_id=j.id)
        except NotFound:  # a journey this user may not open
            continue
        if sheet["responses"]:
            out.append(sheet)
    return out


def railway_feedback_sheets(db: Session, p: Principal, *, division_id, date_from: date, date_to: date,
                            train_id: uuid.UUID | None = None, journey_id: uuid.UUID | None = None) -> list[dict]:
    """Railway feedback sheets (reports.railway_feedback_sheet) for the journeys the report filters pick out,
    keeping only those with railway feedback."""
    from app.services.reports import railway_feedback_sheet
    out = []
    for j in _journeys(db, p, RAILWAY_SHEET_RIGHTS, division_id, date_from, date_to, train_id, journey_id):
        try:
            sheet = railway_feedback_sheet(db, p, journey_id=j.id)
        except NotFound:  # a journey this user may not open
            continue
        if sheet["responses"]:
            out.append(sheet)
    return out


# ---- inventory issue / return sheet ------------------------------------------------------------------------


def inventory_sheet(db: Session, p: Principal, *, division_id, date_from: date, date_to: date,
                    train_id: uuid.UUID | None = None, journey_id: uuid.UUID | None = None) -> dict:
    """Bedroll issue / return statement: per journey (date, train, days) and coach, each item issued and returned,
    with the staff who received or handed it back. Every coach of every journey is listed, zeros included; stock
    not given to a coach is shown on a row of its own (coach_code null). Missing = issued - returned, by the reader."""
    journeys = _journeys(db, p, ("reports.inventory",), division_id, date_from, date_to, train_id, journey_id)
    ids = [j.id for j in journeys]
    divisions = sorted({j.division_id for j in journeys}) or _divisions(p, division_id, "reports.inventory")
    moved = defaultdict(lambda: {"issued": defaultdict(float), "returned": defaultdict(float)})  # (journey, coach) -> qty by item
    staff = defaultdict(list)  # (journey, coach) -> names in order of first movement
    used_items = set()
    if ids:
        rows = db.execute(
            select(InventoryTransaction.journey_id, InventoryTransaction.coach_code, InventoryTransaction.item_id,
                   InventoryTransaction.txn_type, func.sum(InventoryTransaction.quantity))
            .where(InventoryTransaction.journey_id.in_(ids))
            .group_by(InventoryTransaction.journey_id, InventoryTransaction.coach_code, InventoryTransaction.item_id,
                      InventoryTransaction.txn_type)).all()
        for jid, coach, item, kind, qty in rows:
            side = "issued" if kind == InventoryTxnType.ISSUE else "returned"
            moved[(jid, coach)][side][str(item)] += float(qty or 0)
            used_items.add(item)
        for jid, coach, name, emp in db.execute(
                select(InventoryTransaction.journey_id, InventoryTransaction.coach_code, User.name, User.emp_id)
                .join(User, User.id == InventoryTransaction.recipient_id)
                .where(InventoryTransaction.journey_id.in_(ids))
                .order_by(InventoryTransaction.created_at)).all():
            label = f"{name} ({emp})" if emp else name
            if label not in staff[(jid, coach)]:
                staff[(jid, coach)].append(label)
    # The division's active items, and any item moved in these journeys (an item switched off since still shows).
    items = db.scalars(select(InventoryItem).where(
        InventoryItem.division_id.in_(divisions),
        or_(InventoryItem.is_active.is_(True), InventoryItem.id.in_(used_items or [uuid.uuid4()])))
        .order_by(InventoryItem.created_at, InventoryItem.name)).all()
    coach_codes = defaultdict(list)
    if ids:
        for jid, code in db.execute(select(JourneyCoach.journey_id, JourneyCoach.code)
                                    .where(JourneyCoach.journey_id.in_(ids)).order_by(JourneyCoach.position)).all():
            coach_codes[jid].append(code)
    out = []
    for j in journeys:
        codes = coach_codes.get(j.id, [])
        extra = sorted({coach for (jid, coach) in moved if jid == j.id and coach not in codes}, key=lambda c: (c is None, c or ""))
        coaches = []
        for code in codes + extra:
            m = moved.get((j.id, code))
            coaches.append(dict(coach_code=code, staff=staff.get((j.id, code), []),
                                issued=dict(m["issued"]) if m else {}, returned=dict(m["returned"]) if m else {}))
        out.append(dict(journey_id=j.id, journey_date=j.journey_date, end_date=j.end_date, train=_train_label(j),
                        train_name=_train_name(j), days=j.duration_days, coaches=coaches))
    return dict(train=_train_filter_label(db, train_id),
                items=[dict(item_id=str(i.id), name=i.name, unit=getattr(i.unit, "value", i.unit)) for i in items],
                journeys=out)
