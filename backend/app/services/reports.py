"""Read-only aggregation. Every figure is computed in PostgreSQL; nothing loads full datasets into Python."""

import uuid
from datetime import date, datetime, time, timedelta

from sqlalchemy import Integer, and_, case, cast, distinct, func, or_, select
from sqlalchemy.orm import Session

from app.errors import BusinessRuleViolation, Forbidden
from app.models import (
    Attendance,
    Complaint,
    ComplaintCategory,
    ComplaintStatus,
    Inspection,
    InventoryItem,
    InventoryTransaction,
    InventoryTxnType,
    Journey,
    JourneyCoach,
    JourneyState,
    JourneyStatus,
    PassengerFeedback,
    PassengerFeedbackRating,
    PassengerFeedbackStatus,
    QuestionBank,
    RailwayFeedback,
    RailwayFeedbackRating,
    StaffAllocation,
    Train,
    User,
    VerificationStatus,
)
from app.security.principal import Principal
from app.sqlcompat import date_text, hours_between, ist_date_text
from app.services.attendance import methods_of
from app.services.feedback_plan import OUTBOUND, RETURN, day_info, leg_windows, per_direction, report_columns
from app.services.inspections import inspection_days
from app.services.journeys import get_journey, journey_state, state_clause
from app.services.policy import get_policy
from app.services.trains import STANDARD_STAGES, stages_of
from app.timeutil import IST, today_ist, utcnow

COUNTED = (PassengerFeedbackStatus.VERIFIED, PassengerFeedbackStatus.COMPLETED)


def _divisions(p: Principal, division_id: uuid.UUID | None, permission: str, *or_any: str) -> list[uuid.UUID]:
    """The divisions a report covers: where the caller holds the report's right (catalog.REPORT_RIGHTS). `or_any`:
    other rights that show the same data, as the full journey report does with the reports it is made of."""
    divisions = p.require_any_division(permission, *or_any)
    if division_id is not None:
        if division_id not in divisions:
            raise Forbidden("Outside your authorized divisions", code="division_forbidden")
        return [division_id]
    return divisions


def _range(date_from: date, date_to: date) -> tuple[datetime, datetime]:
    if date_to < date_from or (date_to - date_from).days > 366:
        raise BusinessRuleViolation("Date range must be ascending and at most one year")
    return (datetime.combine(date_from, time.min, IST), datetime.combine(date_to + timedelta(days=1), time.min, IST))


def _journeys_in(divisions, date_from: date, date_to: date, journey_id: uuid.UUID | None = None):
    """The divisions' journeys of the period; with `journey_id`, that one journey whatever its dates."""
    if journey_id is not None:
        return and_(Journey.division_id.in_(divisions), Journey.id == journey_id)
    return and_(Journey.division_id.in_(divisions), Journey.journey_date <= date_to, Journey.end_date >= date_from)


def _of_train(train_id: uuid.UUID | None):
    """A journey matches a train filter when the train is its outbound or its return (linked) train."""
    return or_(Journey.train_id == train_id, Journey.linked_train_id == train_id)


def _train_scope(col, train_id: uuid.UUID | None, journey_id: uuid.UUID | None = None) -> tuple:
    """Where-clauses narrowing records (by their journey_id column `col`) to one train's journeys, and to one
    journey when given; none without either."""
    scope = (col.in_(select(Journey.id).where(_of_train(train_id))),) if train_id is not None else ()
    return scope + ((col == journey_id,) if journey_id is not None else ())


def _journey_scope(train_id: uuid.UUID | None, journey_id: uuid.UUID | None) -> tuple:
    """The same narrowing on a query over Journey itself."""
    return (*((_of_train(train_id),) if train_id is not None else ()),
            *((Journey.id == journey_id,) if journey_id is not None else ()))


def _period(col, date_from: date, date_to: date, journey_id: uuid.UUID | None) -> tuple:
    """Records of the period by their date column `col`; with a journey, all of that journey's records
    whatever their date, as the journey statements do (detail_reports._journeys): a journey picked is
    reported whole, not cut at the period's edge."""
    return () if journey_id is not None else (col.between(date_from, date_to),)


# ---- journey summary ---------------------------------------------------------------------------------------


def journey_summary(db: Session, p: Principal, journey_id: uuid.UUID) -> dict:
    j = get_journey(db, p, journey_id)
    if not (p.has("reports.read", j.division_id) or j.supervisor_id == p.id):
        raise Forbidden("Missing permission reports.read", code="permission_denied")
    jid = j.id
    staff = db.scalar(select(func.count()).where(StaffAllocation.journey_id == jid, StaffAllocation.removed_at.is_(None)))
    by_stage = dict(db.execute(select(Attendance.stage, func.count()).where(Attendance.journey_id == jid).group_by(Attendance.stage)).all())
    methods = methods_of(get_policy(db, j.division_id))
    stage_count = len(stages_of(j))
    full = db.scalar(select(func.count()).select_from(
        select(Attendance.employee_id).where(Attendance.journey_id == jid, Attendance.method.in_(methods))
        .group_by(Attendance.employee_id)
        .having(func.count() == stage_count * len(methods)).subquery()))
    # Done | required, as Inspections: every stage of the journey for every person allotted to it. A stage is
    # done for a person once it is marked (by any of the division's methods), as in the journey report.
    allotted = select(StaffAllocation.user_id).where(StaffAllocation.journey_id == jid, StaffAllocation.removed_at.is_(None))
    att_done = db.scalar(select(func.count()).select_from(
        select(Attendance.employee_id, Attendance.stage).where(
            Attendance.journey_id == jid, Attendance.method.in_(methods), Attendance.stage <= stage_count,
            Attendance.employee_id.in_(allotted)).distinct().subquery()))
    coaches = db.scalar(select(func.count()).where(JourneyCoach.journey_id == jid))
    phases = int(j.before_inspection_enabled) + int(j.after_inspection_enabled)
    required = coaches * inspection_days(j) * j.inspection_rounds_per_day * phases
    done = db.scalar(select(func.count()).where(Inspection.journey_id == jid))
    fb = dict(db.execute(select(PassengerFeedback.status, func.count()).where(PassengerFeedback.journey_id == jid)
                         .group_by(PassengerFeedback.status)).all())
    railway = db.scalar(select(func.count()).where(RailwayFeedback.journey_id == jid, RailwayFeedback.verification_status != "rejected"))
    fb_done, fb_required, rail_required = _feedback_progress(db, j, railway)
    now = utcnow()
    c_open, c_overdue, c_closed = db.execute(select(
        func.count().filter(Complaint.status != ComplaintStatus.COMPLETED),
        func.count().filter(Complaint.status != ComplaintStatus.COMPLETED, Complaint.due_at < now),
        func.count().filter(Complaint.status == ComplaintStatus.COMPLETED),
    ).where(Complaint.journey_id == jid)).one()
    inv = db.scalar(select(func.count()).where(InventoryTransaction.journey_id == jid))
    return dict(
        journey_id=jid, state=journey_state(j).value, staff_allocated=staff, attendance_records=sum(by_stage.values()),
        attendance_by_stage={s: by_stage.get(s, 0) for s in range(1, stage_count + 1)}, staff_fully_attended=full,
        attendance_done=att_done, attendance_required=staff * stage_count,
        passenger_feedback_done=fb_done, passenger_feedback_required=fb_required,
        railway_feedback_done=min(railway, rail_required), railway_feedback_required=rail_required,
        inspections_required=required, inspections_done=done,
        inspection_completion_pct=round(100 * done / required, 2) if required else None,
        passenger_feedback_counted=sum(fb.get(s, 0) for s in COUNTED),
        passenger_feedback_completed=fb.get(PassengerFeedbackStatus.COMPLETED, 0),
        passenger_feedback_pending=fb.get(PassengerFeedbackStatus.DRAFT, 0),
        passenger_feedback_void=fb.get(PassengerFeedbackStatus.VOID, 0),
        railway_feedback=railway, complaints_open=c_open, complaints_overdue=c_overdue, complaints_closed=c_closed,
        inventory_lines=inv,
    )


def _feedback_progress(db: Session, j: Journey, railway: int) -> tuple[int, int | None, int]:
    """Passenger feedback done | required, and railway feedback required, as the Feedback page counts them.

    Passenger: Train Master's number per coach and direction (feedback_plan.per_direction), in every coach, up
    and down. Done counts completed feedback up to that number in each coach and direction, so a coach with more
    than it needs does not make up for one that is short. No number (or feedback off): required is None and done
    every completed feedback. Railway: Train Master's number in each direction (one each without a number)."""
    train = j.train
    dirs = sorted({leg.direction for leg in j.legs} or {w["direction"] for w in leg_windows(j)})
    per_dir = per_direction(train) if train is not None and train.feedback_enabled else 0
    completed = db.scalars(select(PassengerFeedback).where(
        PassengerFeedback.journey_id == j.id, PassengerFeedback.status == PassengerFeedbackStatus.COMPLETED)).all()
    if per_dir:
        codes = {c.code for c in j.coaches}
        _, cols = report_columns(j, completed, per_dir)
        done = len({(f.coach_code, cols[f.id]) for f in completed if f.coach_code in codes})
        required = per_dir * len(dirs) * len(codes)
    else:
        done, required = len(completed), None
    rail_required = ((train.railway_feedback_target if train is not None else None) or 1) * len(dirs)
    return done, required, rail_required


# ---- attendance --------------------------------------------------------------------------------------------


def attendance_report(db: Session, p: Principal, *, division_id, date_from: date, date_to: date, group_by: str,
                      train_id: uuid.UUID | None = None) -> list[dict]:
    divisions = _divisions(p, division_id, "reports.attendance_summary")
    start, end = _range(date_from, date_to)
    if group_by == "employee":
        stmt = select(Attendance.employee_id, func.concat(User.name, " (", User.emp_id, ")")) \
            .join(User, User.id == Attendance.employee_id)
        group = [Attendance.employee_id, User.name, User.emp_id]
    elif group_by == "journey":
        stmt = select(Attendance.journey_id, func.concat(Train.train_no, " / ", date_text(db, Journey.journey_date))) \
            .join(Journey, Journey.id == Attendance.journey_id).join(Train, Train.id == Journey.train_id)
        group = [Attendance.journey_id, Journey.journey_date, Train.train_no]
    else:
        raise BusinessRuleViolation("group_by must be employee or journey")
    # One column per standard stage (services/trains.STANDARD_STAGES: three going out, three coming back).
    n = len(STANDARD_STAGES)
    stage_cols = [func.count().filter(Attendance.stage == s) for s in range(1, n + 1)]
    stmt = stmt.add_columns(
        func.count(distinct(Attendance.journey_id)), func.count(), *stage_cols,
        func.count().filter(Attendance.verification_status == VerificationStatus.VERIFIED),
        func.count().filter(Attendance.verification_status == VerificationStatus.REJECTED),
    ).where(Attendance.division_id.in_(divisions), Attendance.device_timestamp >= start, Attendance.device_timestamp < end,
            *_train_scope(Attendance.journey_id, train_id)) \
        .group_by(*group).order_by(*group[1:])
    return [dict(key_id=r[0], label=r[1], journeys=r[2], records=r[3], stages={s: r[3 + s] for s in range(1, n + 1)},
                 verified=r[4 + n], rejected=r[5 + n]) for r in db.execute(stmt)]


# ---- inspections -------------------------------------------------------------------------------------------


def inspection_report(db: Session, p: Principal, *, division_id, date_from: date, date_to: date, coach_wise: bool,
                      train_id: uuid.UUID | None = None, journey_id: uuid.UUID | None = None) -> list[dict]:
    divisions = _divisions(p, division_id, "reports.inspections")
    per_coach = case((and_(Journey.inspection_columns.is_not(None), Journey.daywise),
                      Journey.inspection_columns * Journey.operational_days),
                     (Journey.inspection_columns.is_not(None), Journey.inspection_columns),
                     (Journey.daywise, Journey.operational_days), else_=1) * Journey.inspection_rounds_per_day * (
        cast(Journey.before_inspection_enabled, Integer) + cast(Journey.after_inspection_enabled, Integer))
    done = (select(Inspection.journey_id, Inspection.coach_code, func.count().label("done"),
                   func.count().filter(Inspection.verification_status == VerificationStatus.VERIFIED).label("verified"),
                   func.count().filter(Inspection.verification_status == VerificationStatus.REJECTED).label("rejected"))
            .group_by(Inspection.journey_id, Inspection.coach_code).subquery())
    base = (select(Journey.id, Train.train_no, Journey.journey_date, JourneyCoach.code, per_coach.label("required"),
                   func.coalesce(done.c.done, 0).label("done"), func.coalesce(done.c.verified, 0).label("verified"),
                   func.coalesce(done.c.rejected, 0).label("rejected"))
            .join(Train, Train.id == Journey.train_id)
            .join(JourneyCoach, JourneyCoach.journey_id == Journey.id)
            .outerjoin(done, and_(done.c.journey_id == Journey.id, done.c.coach_code == JourneyCoach.code))
            .where(_journeys_in(divisions, date_from, date_to, journey_id), Journey.status != JourneyStatus.CANCELLED,
                   *_journey_scope(train_id, None)))
    if coach_wise:
        rows = db.execute(base.order_by(Journey.journey_date, Train.train_no, JourneyCoach.position)).all()
        return [dict(journey_id=r[0], train_no=r[1], journey_date=r[2], coach_code=r[3], required=r[4], done=r[5],
                     completion_pct=round(100 * r[5] / r[4], 2) if r[4] else None, verified=r[6], rejected=r[7]) for r in rows]
    sub = base.subquery()
    rows = db.execute(select(sub.c.id, sub.c.train_no, sub.c.journey_date, func.sum(sub.c.required), func.sum(sub.c.done),
                             func.sum(sub.c.verified), func.sum(sub.c.rejected))
                      .group_by(sub.c.id, sub.c.train_no, sub.c.journey_date).order_by(sub.c.journey_date, sub.c.train_no)).all()
    return [dict(journey_id=r[0], train_no=r[1], journey_date=r[2], coach_code=None, required=int(r[3]), done=int(r[4]),
                 completion_pct=round(100 * int(r[4]) / int(r[3]), 2) if r[3] else None, verified=int(r[5]), rejected=int(r[6]))
            for r in rows]


# ---- feedback ----------------------------------------------------------------------------------------------


def _banks_used(db: Session, divisions, audience: str) -> list[uuid.UUID]:
    model = PassengerFeedback if audience == "passenger" else RailwayFeedback
    return list(db.scalars(select(model.bank_id).where(model.division_id.in_(divisions)).distinct()).all())


def _bank_for(db: Session, divisions, audience: str, bank_id: uuid.UUID | None) -> QuestionBank | None:
    """The bank given, else the one bank these divisions' feedback was collected with. When a bank was replaced
    (or a division got its own) and several were used, the question-wise reports show the current one: an
    active bank first, a station's or the default before a train's own (Train Master), a division's own before the
    default, then the newest."""
    if bank_id is not None:
        bank = db.get(QuestionBank, bank_id)
        if bank is None or bank.audience not in (audience, "passenger") or (bank.division_id is not None and bank.division_id not in divisions):
            raise BusinessRuleViolation("Question bank not available")
        return bank
    used = _banks_used(db, divisions, audience)
    if len(used) <= 1:
        return db.get(QuestionBank, used[0]) if used else None
    banks = db.scalars(select(QuestionBank).where(QuestionBank.id.in_(used))).all()
    return min(banks, key=lambda b: (not b.is_active, b.train_id is not None, b.division_id is None,
                                     -b.created_at.timestamp()), default=None)


def _psi_banks(db: Session, divisions, bank_id: uuid.UUID | None) -> dict:
    """PSI may mix banks: each bank's feedback is scored with that bank's own questions, weights and scale.
    bank id -> (bank, weights, span) for the bank given, else every passenger bank these divisions used."""
    if bank_id is not None:
        banks = [_bank_for(db, divisions, "passenger", bank_id)]
    else:
        used = _banks_used(db, divisions, "passenger")
        banks = db.scalars(select(QuestionBank).where(QuestionBank.id.in_(used))).all() if used else []
    return {b.id: (b, _psi_weights(b)[0], float(b.scale_max - b.scale_min)) for b in banks}


def _psi_mixed(parts) -> float | None:
    """One PSI from per-bank PSIs, each weighted by the forms scored with that bank: (psi, forms) pairs."""
    scored = [(psi, n) for psi, n in parts if psi is not None and n]
    total = sum(n for _, n in scored)
    return sum(psi * n for psi, n in scored) / total if total else None


def feedback_report(db: Session, p: Principal, *, audience: str, division_id, date_from: date, date_to: date,
                    journey_id: uuid.UUID | None, bank_id: uuid.UUID | None, train_id: uuid.UUID | None = None) -> dict:
    divisions = _divisions(p, division_id, f"reports.{audience}_feedback")
    start, end = _range(date_from, date_to)
    bank = _bank_for(db, divisions, audience, bank_id)
    if audience == "passenger":
        model, rating = PassengerFeedback, PassengerFeedbackRating
        by_status = dict(db.execute(select(model.status, func.count()).where(
            model.division_id.in_(divisions), model.server_timestamp >= start, model.server_timestamp < end,
            *([model.journey_id == journey_id] if journey_id else []), *_train_scope(model.journey_id, train_id)).group_by(model.status)).all())
        counted = (model.status == PassengerFeedbackStatus.COMPLETED,)
        by_class = dict(db.execute(select(model.coach_class, func.count()).where(
            model.division_id.in_(divisions), model.server_timestamp >= start, model.server_timestamp < end, *counted,
            *([model.journey_id == journey_id] if journey_id else []), *_train_scope(model.journey_id, train_id)).group_by(model.coach_class)).all())
    else:
        model, rating = RailwayFeedback, RailwayFeedbackRating
        by_status = dict(db.execute(select(model.verification_status, func.count()).where(
            model.division_id.in_(divisions), model.server_timestamp >= start, model.server_timestamp < end,
            *([model.journey_id == journey_id] if journey_id else []), *_train_scope(model.journey_id, train_id)).group_by(model.verification_status)).all())
        counted = (model.verification_status != "rejected",)
        by_class = {}
    questions = []
    if bank is not None:
        stats = dict((qid, (n, avg)) for qid, n, avg in db.execute(
            select(rating.question_id, func.count(), func.avg(rating_value(bank, rating.value)))
            .join(model, model.id == rating.feedback_id)
            .where(model.bank_id == bank.id, model.division_id.in_(divisions), model.server_timestamp >= start,
                   model.server_timestamp < end, *counted, *([model.journey_id == journey_id] if journey_id else []), *_train_scope(model.journey_id, train_id))
            .group_by(rating.question_id)))
        for q in bank.questions:
            n, avg = stats.get(q.id, (0, None))
            if not is_rating(q):
                avg = None  # choice / checkbox / text answers have no average
            questions.append(dict(question_id=q.id, position=q.position, text_en=q.text_en, responses=n,
                                  average=round(float(avg), 3) if avg is not None else None))
    return dict(audience=audience, bank_id=bank.id if bank else None, scale_min=bank.scale_min if bank else None,
                scale_max=bank.scale_max if bank else None, total=sum(by_status.values()),
                by_status={str(getattr(k, "value", k)): v for k, v in by_status.items()},
                by_coach_class={str(getattr(k, "value", k)): v for k, v in by_class.items()}, questions=questions)


def rating_value(bank: QuestionBank | None, col):
    """A rating as reports count it: the bank's score for that face (option_scores, 0-1) put back on the bank's
    scale (scale_min + score * span), so every average and PSI formula works unchanged. Without scores the
    rating itself (evenly spaced faces). `col` is a SQL column, or a plain number.
    The scores are taken relative to the best face, so the best answer always counts 100% in PSI: a bank whose
    scores are the paper form's marks / 10 (0, 0.1, 0.2, 0.3) scores like 0, 1/3, 2/3, 1."""
    scores = getattr(bank, "option_scores", None) if bank is not None else None
    top = max((float(s) for s in scores), default=0) if scores else 0
    if not scores or top <= 0:
        return col
    span = bank.scale_max - bank.scale_min
    mapped = {bank.scale_min + i: bank.scale_min + float(s) / top * span for i, s in enumerate(scores)}
    if col is None or isinstance(col, (int, float)):
        return mapped.get(col, col) if col is not None else None
    return case(mapped, value=col, else_=col)


def is_rating(q) -> bool:
    """Rating questions (the emoji scale) are the ones scored; choice, checkbox and text answers are not."""
    return (q.answer_type or "rating") == "rating"


def _psi_weights(bank: QuestionBank) -> tuple[dict, str]:
    """Each rating question's PSI weight: the bank's own when every rating question has one ("configured"),
    else 1 each ("equal"), so PSI is always available and an admin's weights change only the balance.
    Choice, checkbox and text questions are not part of PSI."""
    rated = [q for q in bank.questions if is_rating(q)]
    if rated and all(q.psi_weight is not None for q in rated):
        return {q.id: float(q.psi_weight) for q in rated}, "configured"
    return {q.id: 1.0 for q in rated}, "equal"


def _psi(weights: dict, averages: dict, scale_min: float, span: float) -> float | None:
    """sum(w * (avg - min)/(max - min)) / sum(w) * 100 over the questions that were answered."""
    rated = [(weights[q], a) for q, a in averages.items() if q in weights and a is not None]
    total = sum(w for w, _ in rated)
    if not total or not span:
        return None
    return sum(w * (float(a) - scale_min) / span for w, a in rated) / total * 100


def _psi_scope(bank: QuestionBank, divisions, date_from: date, date_to: date, train_id: uuid.UUID | None = None,
               journey_id: uuid.UUID | None = None) -> tuple:
    return (PassengerFeedback.bank_id == bank.id, PassengerFeedback.division_id.in_(divisions),
            PassengerFeedback.status == PassengerFeedbackStatus.COMPLETED,
            *_period(PassengerFeedback.feedback_date, date_from, date_to, journey_id),
            *_train_scope(PassengerFeedback.journey_id, train_id, journey_id))


def psi_report(db: Session, p: Principal, *, division_id, date_from: date, date_to: date, bank_id: uuid.UUID | None,
               train_id: uuid.UUID | None = None, journey_id: uuid.UUID | None = None) -> list[dict]:
    """Weighted, scale-normalised index per journey: sum(w * (avg - min)/(max - min)) / sum(w) * 100, from
    completed feedback. Weights: _psi_weights (equal when the bank's are not all set). Feedback collected with
    different banks is scored per bank and combined by forms (_psi_mixed)."""
    divisions = _divisions(p, division_id, "reports.psi")
    banks = _psi_banks(db, divisions, bank_id)
    if not banks:
        return []
    scope = (PassengerFeedback.bank_id.in_(list(banks)), PassengerFeedback.division_id.in_(divisions),
             PassengerFeedback.status == PassengerFeedbackStatus.COMPLETED,
             *_period(PassengerFeedback.feedback_date, date_from, date_to, journey_id),
             *_train_scope(PassengerFeedback.journey_id, train_id, journey_id))
    # Counted per rating value so each bank's face scores (rating_value) can be applied to its own forms.
    tally: dict = {}  # (journey, bank, question) -> [sum, count]
    for jid, bid, qid, value, n in db.execute(
            select(PassengerFeedback.journey_id, PassengerFeedback.bank_id, PassengerFeedbackRating.question_id,
                   PassengerFeedbackRating.value, func.count())
            .join(PassengerFeedback, PassengerFeedback.id == PassengerFeedbackRating.feedback_id)
            .where(*scope, PassengerFeedbackRating.value.is_not(None))
            .group_by(PassengerFeedback.journey_id, PassengerFeedback.bank_id, PassengerFeedbackRating.question_id,
                      PassengerFeedbackRating.value)):
        t = tally.setdefault((jid, bid, qid), [0.0, 0])
        t[0] += float(rating_value(banks[bid][0], value)) * n
        t[1] += n
    averages: dict = {}  # journey -> bank -> question -> average
    for (jid, bid, qid), (total, n) in tally.items():
        averages.setdefault(jid, {}).setdefault(bid, {})[qid] = total / n
    if not averages:
        return []
    counts = {(jid, bid): n for jid, bid, n in db.execute(
        select(PassengerFeedback.journey_id, PassengerFeedback.bank_id, func.count()).where(*scope)
        .group_by(PassengerFeedback.journey_id, PassengerFeedback.bank_id))}
    out = []
    for jid, train_no, journey_date in db.execute(
            select(Journey.id, Train.train_no, Journey.journey_date).join(Train, Train.id == Journey.train_id)
            .where(Journey.id.in_(list(averages))).order_by(Journey.journey_date, Train.train_no)):
        score = _psi_mixed(
            (_psi(banks[bid][1], avgs, float(banks[bid][0].scale_min), banks[bid][2]), counts.get((jid, bid), 0))
            for bid, avgs in averages[jid].items())
        if score is not None:
            out.append(dict(journey_id=jid, train_no=train_no, journey_date=journey_date,
                            responses=sum(n for (j, _), n in counts.items() if j == jid), psi=round(score, 2)))
    return out


def psi_questions_report(db: Session, p: Principal, *, division_id, date_from: date, date_to: date,
                         bank_id: uuid.UUID | None, train_id: uuid.UUID | None = None,
                         journey_id: uuid.UUID | None = None) -> dict | None:
    """PSI of the whole period broken down by question: each question's average, its score on 0-100, its
    share of the weight, what it contributes to PSI and the points it loses (share * (100 - score)).
    The contributions add up to the period's PSI, so the questions losing most points are where to act."""
    divisions = _divisions(p, division_id, "reports.psi")
    bank = _bank_for(db, divisions, "passenger", bank_id)
    if bank is None or not any(is_rating(q) for q in bank.questions):
        return None
    weights, weighting = _psi_weights(bank)
    span = float(bank.scale_max - bank.scale_min)
    scope = _psi_scope(bank, divisions, date_from, date_to, train_id, journey_id)
    stats = {qid: (n, avg) for qid, n, avg in db.execute(
        select(PassengerFeedbackRating.question_id, func.count(), func.avg(rating_value(bank, PassengerFeedbackRating.value)))
        .join(PassengerFeedback, PassengerFeedback.id == PassengerFeedbackRating.feedback_id).where(*scope)
        .group_by(PassengerFeedbackRating.question_id))}
    responses = db.scalar(select(func.count()).select_from(PassengerFeedback).where(*scope)) or 0
    answered = sum(weights[q] for q in stats if q in weights)
    rows = []
    for q in sorted((q for q in bank.questions if is_rating(q)), key=lambda q: q.position):
        n, avg = stats.get(q.id, (0, None))
        score = (float(avg) - bank.scale_min) / span * 100 if avg is not None and span else None
        share = weights[q.id] / answered if score is not None and answered else None
        rows.append(dict(question_id=q.id, position=q.position, text_en=q.text_en, weight=weights[q.id],
                         responses=n, average=round(float(avg), 3) if avg is not None else None,
                         score=round(score, 2) if score is not None else None,
                         weight_share=round(share * 100, 2) if share is not None else None,
                         contribution=round(share * score, 2) if share is not None else None,
                         points_lost=round(share * (100 - score), 2) if share is not None else None))
    psi = _psi(weights, {q: a for q, (_, a) in stats.items()}, float(bank.scale_min), span)
    return dict(bank_id=bank.id, scale_min=bank.scale_min, scale_max=bank.scale_max, weighting=weighting,
                responses=responses, psi=round(psi, 2) if psi is not None else None, questions=rows)


def _answers(bank: QuestionBank, ratings) -> list[dict]:
    """Every answered question of one feedback, in the bank's order, with all its options and the ones picked
    (0-based), for the report's answer pop-up. Ratings use the bank's faces (or its numbers); choice and
    checkbox questions their own options; text answers only `text`."""
    given = {r.question_id: r for r in ratings}
    faces = list(bank.option_labels) if bank.option_labels else [str(v) for v in range(bank.scale_min, bank.scale_max + 1)]
    # What each face is worth, 0-1 (the bank's option_scores, else evenly spaced): the paper forms' marks (x 10).
    n = len(faces)
    scores = ([float(x) for x in bank.option_scores] if bank.option_scores and len(bank.option_scores) == n
              else [round(i / (n - 1), 4) if n > 1 else 1.0 for i in range(n)])
    out = []
    for q in bank.questions:
        r = given.get(q.id)
        if r is None:
            continue
        extra = {}
        if q.answer_type == "rating":
            options, picked = faces, ([r.value - bank.scale_min] if r.value is not None else [])
            extra = {"scores": scores}
        elif q.answer_type == "choice":
            options, picked = list(q.options or []), ([r.value - 1] if r.value is not None else [])
        elif q.answer_type == "checkbox":
            options, picked = list(q.options or []), [c - 1 for c in (r.choices or [])]
        else:
            options, picked = [], []
        out.append(dict(position=q.position, question=q.text_en, question_hi=q.text_hi, answer_type=q.answer_type,
                        options=options, picked=picked, text=r.answer_text, **extra))
    return out


def _paper_form(bank: QuestionBank, coach_class) -> uuid.UUID | None:
    """The paper form (Masters > Feedback forms) a feedback on this bank prints on: the bank's AC form for an AC
    coach, its other form for Non-AC and General coaches. None = the drawn form."""
    return bank.form_ac_id if str(getattr(coach_class, "value", coach_class)) == "AC" else bank.form_non_ac_id


def _leg_train(j: Journey, f, col: int, per_dir: int) -> tuple[str | None, str | None]:
    """The one train a feedback was taken on (number, name): the passenger's train (a checked ticket names it),
    else the train of the direction its D column is in (D1.. up, the rest down), else of the direction of its day.
    The official paper form writes this train alone, not both trains of the round trip."""
    trains = {OUTBOUND: j.train, RETURN: j.linked_train}
    no = getattr(f, "train_no", None)
    if no:
        t = next((t for t in trains.values() if t is not None and t.train_no == no), None)
        return no, t.name if t is not None else getattr(f, "pnr_train_name", None)
    d = None
    if per_dir:
        dirs = sorted({leg.direction for leg in j.legs} or {w["direction"] for w in leg_windows(j)})
        d = dirs[min((col - 1) // per_dir, len(dirs) - 1)] if dirs else None
    if d not in trains:
        d = getattr(f, "direction", None)
        if d not in trains:
            d = day_info(j, f.journey_day)["direction"]
    t = trains.get(d)
    return (t.train_no, t.name) if t is not None else (None, None)


def feedback_sheet(db: Session, p: Principal, *, journey_id: uuid.UUID) -> dict:
    """One journey's completed passenger feedback laid out coach by round (the coach sheet; D1, D2, ... are
    feedback_plan.report_columns, called `days` here as the apps read them): each entry
    with its PSI and per-question scores, time, PNR check and ticket, location, passenger name and masked
    mobile. Totals are the sum of the ratings given; PSI is the same weighted index as psi_report."""
    j = get_journey(db, p, journey_id)
    _divisions(p, j.division_id, "reports.passenger_feedback", "reports.journey_full", "reports.feedback_forms")
    feedback = db.scalars(select(PassengerFeedback).where(
        PassengerFeedback.journey_id == j.id, PassengerFeedback.status == PassengerFeedbackStatus.COMPLETED)
        .order_by(PassengerFeedback.completed_at, PassengerFeedback.server_timestamp)).all()
    banks = {b.id: b for b in db.scalars(select(QuestionBank).where(
        QuestionBank.id.in_({f.bank_id for f in feedback}))).all()} if feedback else {}
    weighting = {b: _psi_weights(bank) for b, bank in banks.items()}
    per_dir = per_direction(j.train)
    days, column = report_columns(j, feedback, per_dir)
    coaches = [c.code for c in sorted(j.coaches, key=lambda c: c.position)]
    kinds = {c.code: c.classification for c in j.coaches}  # AC / NON_AC / GEN: which official form a coach's feedback goes on
    coaches += sorted({f.coach_code for f in feedback} - set(coaches))
    cells: dict = {c: {} for c in coaches}
    for f in feedback:
        bank = banks[f.bank_id]
        weights, _ = weighting[f.bank_id]
        span = float(bank.scale_max - bank.scale_min)
        position = {q.id: q.position for q in bank.questions}
        given = {r.question_id: r.value for r in f.ratings if r.question_id in weights and r.value is not None}
        values = {q: rating_value(bank, v) for q, v in given.items()}
        psi = _psi(weights, values, float(bank.scale_min), span)
        leg_no, leg_name = _leg_train(j, f, column[f.id], per_dir)
        cells[f.coach_code].setdefault(column[f.id], []).append(dict(
            id=f.id, psi=round(psi, 2) if psi is not None else None,
            scores=[dict(position=position.get(qid), score=round((v - bank.scale_min) / span, 2) if span else None)
                    for qid, v in sorted(values.items(), key=lambda kv: position.get(kv[0], 0))],
            total=sum(given.values()), time=f.completed_at or f.device_timestamp, answers=_answers(bank, f.ratings),
            passenger_name=f.passenger_name, mobile=f.mobile, mobile_masked=f.mobile_masked,
            pnr=f.pnr, pnr_status=f.pnr_status, pnr_coach=f.pnr_coach, pnr_berth_no=f.pnr_berth_no,
            pnr_berth_code=f.pnr_berth_code, pnr_booking_status=f.pnr_booking_status,
            train_no=f.train_no, train_name=f.pnr_train_name, pnr_class=f.pnr_class,
            leg_train_no=leg_no, leg_train_name=leg_name,
            coach_code=f.coach_code, coach_class=f.coach_class, coach_source=f.coach_source, seat_no=f.seat_no, ticket_no=f.ticket_no,
            bank_id=bank.id, form_id=_paper_form(bank, f.coach_class or kinds.get(f.coach_code)),
            latitude=f.latitude, longitude=f.longitude, location_name=f.location_name))
    rows = []
    for c in coaches:
        entries = [e for d in cells[c].values() for e in d]
        scored = [e["psi"] for e in entries if e["psi"] is not None]
        rows.append(dict(coach_code=c, coach_class=kinds.get(c), days={d: cells[c].get(d, []) for d in range(1, days + 1)},
                         responses=len(entries), total=sum(e["total"] for e in entries),
                         psi=round(sum(scored) / len(scored), 2) if scored else None))
    every = [e["psi"] for r in rows for d in r["days"].values() for e in d if e["psi"] is not None]
    return dict(journey_id=j.id, train_id=j.train_id, linked_train_id=j.linked_train_id,
                train_no=j.train.train_no, train_name=j.train.name,
                linked_train_no=j.linked_train.train_no if j.linked_train else None,
                linked_train_name=j.linked_train.name if j.linked_train else None,
                journey_date=j.journey_date, end_date=j.end_date, days=days,
                weighting=sorted({w for _, w in weighting.values()}), rows=rows,
                responses=len(feedback), total=sum(r["total"] for r in rows),
                psi=round(sum(every) / len(every), 2) if every else None)


def railway_feedback_sheet(db: Session, p: Principal, *, journey_id: uuid.UUID) -> dict:
    """One journey's railway feedback laid out like the passenger sheet: coach by feedback (D1 up, D2 down), each entry with its
    PSI and per-question scores, time, the official (name, employee ID, designation), comments, location and
    verification status. Rejected feedback is left out. Feedback without a coach is listed under "—"."""
    j = get_journey(db, p, journey_id)
    _divisions(p, j.division_id, "reports.railway_feedback", "reports.journey_full", "reports.feedback_forms")
    feedback = db.scalars(select(RailwayFeedback).where(
        RailwayFeedback.journey_id == j.id, RailwayFeedback.verification_status != VerificationStatus.REJECTED.value)
        .order_by(RailwayFeedback.device_timestamp, RailwayFeedback.server_timestamp)).all()
    banks = {b.id: b for b in db.scalars(select(QuestionBank).where(
        QuestionBank.id.in_({f.bank_id for f in feedback}))).all()} if feedback else {}
    weighting = {b: _psi_weights(bank) for b, bank in banks.items()}
    days, column = report_columns(j, feedback, 1, group=lambda f: None)  # F1 up, F2 down, as on the Feedback page
    no_coach = "—"
    coaches = [c.code for c in sorted(j.coaches, key=lambda c: c.position)]
    kinds = {c.code: c.classification for c in j.coaches}  # AC / NON_AC / GEN: which official form a coach's feedback goes on
    coaches += sorted({f.coach_code or no_coach for f in feedback} - set(coaches))
    cells: dict = {c: {} for c in coaches}
    for f in feedback:
        bank = banks[f.bank_id]
        weights, _ = weighting[f.bank_id]
        span = float(bank.scale_max - bank.scale_min)
        position = {q.id: q.position for q in bank.questions}
        given = {r.question_id: r.value for r in f.ratings if r.question_id in weights and r.value is not None}
        values = {q: rating_value(bank, v) for q, v in given.items()}
        psi = _psi(weights, values, float(bank.scale_min), span)
        leg_no, leg_name = _leg_train(j, f, column[f.id], 1)
        cells[f.coach_code or no_coach].setdefault(column[f.id], []).append(dict(
            id=f.id, psi=round(psi, 2) if psi is not None else None,
            scores=[dict(position=position.get(qid), score=round((v - bank.scale_min) / span, 2) if span else None)
                    for qid, v in sorted(values.items(), key=lambda kv: position.get(kv[0], 0))],
            total=sum(given.values()), time=f.device_timestamp, answers=_answers(bank, f.ratings),
            official_name=f.official_name, railway_employee_id=f.railway_employee_id, designation=f.designation,
            comments=f.comments, verification_status=f.verification_status, coach_code=f.coach_code,
            leg_train_no=leg_no, leg_train_name=leg_name,
            bank_id=bank.id, form_id=_paper_form(bank, kinds.get(f.coach_code)),
            latitude=f.latitude, longitude=f.longitude, location_name=f.location_name))
    rows = []
    for c in coaches:
        entries = [e for d in cells[c].values() for e in d]
        scored = [e["psi"] for e in entries if e["psi"] is not None]
        rows.append(dict(coach_code=c, coach_class=kinds.get(c), days={d: cells[c].get(d, []) for d in range(1, days + 1)},
                         responses=len(entries), total=sum(e["total"] for e in entries),
                         psi=round(sum(scored) / len(scored), 2) if scored else None))
    every = [e["psi"] for r in rows for d in r["days"].values() for e in d if e["psi"] is not None]
    return dict(journey_id=j.id, train_id=j.train_id, linked_train_id=j.linked_train_id,
                train_no=j.train.train_no, train_name=j.train.name,
                linked_train_no=j.linked_train.train_no if j.linked_train else None,
                linked_train_name=j.linked_train.name if j.linked_train else None,
                journey_date=j.journey_date, end_date=j.end_date, days=days,
                weighting=sorted({w for _, w in weighting.values()}), rows=rows,
                responses=len(feedback), total=sum(r["total"] for r in rows),
                psi=round(sum(every) / len(every), 2) if every else None)


# ---- complaints / inventory --------------------------------------------------------------------------------


def complaint_report(db: Session, p: Principal, *, division_id, date_from: date, date_to: date,
                     train_id: uuid.UUID | None = None, journey_id: uuid.UUID | None = None) -> dict:
    divisions = _divisions(p, division_id, "reports.complaints")
    start, end = _range(date_from, date_to)
    # A journey picked: all its complaints, whatever day they were lodged (_period).
    period = () if journey_id is not None else (Complaint.server_timestamp >= start, Complaint.server_timestamp < end)
    scope = (Complaint.division_id.in_(divisions), *period, *_train_scope(Complaint.journey_id, train_id, journey_id))
    by_status = dict(db.execute(select(Complaint.status, func.count()).where(*scope).group_by(Complaint.status)).all())
    overdue = db.scalar(select(func.count()).where(*scope, Complaint.status != ComplaintStatus.COMPLETED, Complaint.due_at < utcnow()))
    by_cat = [dict(category_id=r[0], category=r[1], total=r[2], open=r[3]) for r in db.execute(
        select(ComplaintCategory.id, ComplaintCategory.name, func.count(),
               func.count().filter(Complaint.status != ComplaintStatus.COMPLETED))
        .join(ComplaintCategory, ComplaintCategory.id == Complaint.category_id).where(*scope)
        .group_by(ComplaintCategory.id, ComplaintCategory.name).order_by(func.count().desc()))]
    avg_hours = db.scalar(select(func.avg(hours_between(db, Complaint.closed_at, Complaint.server_timestamp)))
                          .where(*scope, Complaint.closed_at.is_not(None)))
    return dict(total=sum(by_status.values()), by_status={k.value: v for k, v in by_status.items()}, overdue=overdue,
                by_category=by_cat, avg_resolution_hours=round(float(avg_hours), 2) if avg_hours is not None else None)


def inventory_report(db: Session, p: Principal, *, division_id, date_from: date, date_to: date,
                     train_id: uuid.UUID | None = None) -> list[dict]:
    divisions = _divisions(p, division_id, "reports.inventory")
    issued = func.sum(case((InventoryTransaction.txn_type == InventoryTxnType.ISSUE, InventoryTransaction.quantity), else_=0))
    returned = func.sum(case((InventoryTransaction.txn_type == InventoryTxnType.RETURN, InventoryTransaction.quantity), else_=0))
    rows = db.execute(select(InventoryItem.id, InventoryItem.name, InventoryItem.unit, issued, returned,
                             func.count(distinct(InventoryTransaction.journey_id)))
                      .join(InventoryItem, InventoryItem.id == InventoryTransaction.item_id)
                      .join(Journey, Journey.id == InventoryTransaction.journey_id)
                      .where(_journeys_in(divisions, date_from, date_to), *((_of_train(train_id),) if train_id is not None else ()))
                      .group_by(InventoryItem.id, InventoryItem.name, InventoryItem.unit).order_by(InventoryItem.name)).all()
    return [dict(item_id=r[0], item_name=r[1], unit=r[2].value, issued=float(r[3]), returned=float(r[4]),
                 consumed=float(r[3]) - float(r[4]), journeys=r[5]) for r in rows]


# ---- dashboard ---------------------------------------------------------------------------------------------


def division_dashboard(db: Session, p: Principal, division_id: uuid.UUID) -> dict:
    p.require("dashboard.read", division_id)
    today = today_ist()
    start, end = _range(today, today)
    in_div = Journey.division_id == division_id
    active = db.scalar(select(func.count()).where(in_div, state_clause(JourneyState.ACTIVE, today)))
    scheduled = db.scalar(select(func.count()).where(in_div, state_clause(JourneyState.SCHEDULED, today)))

    def today_count(model, ts_col, *extra):
        return db.scalar(select(func.count()).where(model.division_id == division_id, ts_col >= start, ts_col < end, *extra))

    now = utcnow()
    return dict(
        division_id=division_id, date=today, journeys_active=active, journeys_scheduled=scheduled,
        attendance_today=today_count(Attendance, Attendance.device_timestamp),
        inspections_today=today_count(Inspection, Inspection.device_timestamp),
        passenger_feedback_today=today_count(PassengerFeedback, PassengerFeedback.server_timestamp, PassengerFeedback.status.in_(COUNTED)),
        railway_feedback_today=today_count(RailwayFeedback, RailwayFeedback.server_timestamp,
                                           RailwayFeedback.verification_status != VerificationStatus.REJECTED.value),
        complaints_open=db.scalar(select(func.count()).where(Complaint.division_id == division_id, Complaint.status != ComplaintStatus.COMPLETED)),
        complaints_overdue=db.scalar(select(func.count()).where(Complaint.division_id == division_id,
                                                                Complaint.status != ComplaintStatus.COMPLETED, Complaint.due_at < now)),
    )


def map_points(db: Session, p: Principal, division_id: uuid.UUID, kind: str, on: date) -> list[dict]:
    """Geo points for map views (latest attendance per employee, or counted passenger feedback) on one IST day."""
    p.require("dashboard.read", division_id)
    start, end = _range(on, on)
    if kind == "attendance":
        latest = (select(Attendance.employee_id, func.max(Attendance.device_timestamp).label("ts"))
                  .where(Attendance.division_id == division_id, Attendance.device_timestamp >= start, Attendance.device_timestamp < end)
                  .group_by(Attendance.employee_id).subquery())
        rows = db.execute(select(Attendance.id, Attendance.journey_id, Attendance.employee_id, Attendance.stage,
                                 Attendance.latitude, Attendance.longitude, Attendance.device_timestamp)
                          .join(latest, and_(latest.c.employee_id == Attendance.employee_id, latest.c.ts == Attendance.device_timestamp))
                          .where(Attendance.division_id == division_id)).all()
        return [dict(id=r[0], journey_id=r[1], employee_id=r[2], stage=r[3], latitude=r[4], longitude=r[5], at=r[6]) for r in rows]
    if kind == "feedback":
        rows = db.execute(select(PassengerFeedback.id, PassengerFeedback.journey_id, PassengerFeedback.coach_code,
                                 PassengerFeedback.latitude, PassengerFeedback.longitude, PassengerFeedback.device_timestamp)
                          .where(PassengerFeedback.division_id == division_id, PassengerFeedback.status.in_(COUNTED),
                                 PassengerFeedback.device_timestamp >= start, PassengerFeedback.device_timestamp < end)
                          .limit(5000)).all()
        return [dict(id=r[0], journey_id=r[1], coach_code=r[2], latitude=r[3], longitude=r[4], at=r[5]) for r in rows]
    raise BusinessRuleViolation("kind must be attendance or feedback")


# ---- overview (Super Admin dashboard) ----------------------------------------------------------------------


def overview(db: Session, p: Principal, *, division_id: uuid.UUID | None, date_from: date, date_to: date) -> dict:
    """Everything the caller may see, counted: across every office for a Super Admin, narrowed by the request's
    ?client_id= (Principal.scope_divisions) and division_id. Counts in the period are by India date; the
    "now" figures (active journeys, open complaints, balances) are as of now whatever the period."""
    from app.models import Client, CreditLedger, Division, DivisionKind, LedgerReason, Role, UserStatus

    divisions = _divisions(p, division_id, "dashboard.read") if (division_id or not p.is_super_admin) \
        else p.scope_divisions()
    start, end = _range(date_from, date_to)
    today = today_ist()
    now = utcnow()

    def in_divs(col):
        return col.in_(divisions)

    # Offices in view: a Super Admin sees every office (including one with no division yet) unless filtered.
    if p.is_super_admin and division_id is None:
        clients_stmt = select(Client.id)
        if p.client_id is not None:
            clients_stmt = clients_stmt.where(Client.id == p.client_id)
    else:
        clients_stmt = select(Division.client_id).where(Division.id.in_(divisions)).distinct()
    client_ids = list(db.scalars(clients_stmt))

    def count(model, *where):
        return db.scalar(select(func.count()).select_from(model).where(*where)) or 0

    def in_period(model, ts_col, *extra):
        return count(model, in_divs(model.division_id), ts_col >= start, ts_col < end, *extra)

    kinds = dict(db.execute(select(Division.kind, func.count()).where(Division.id.in_(divisions))
                            .group_by(Division.kind)).all())
    users_live = (in_divs(User.division_id), User.status != UserStatus.DELETED)
    ledger_in_view = (CreditLedger.client_id.in_(client_ids), CreditLedger.created_at >= start,
                      CreditLedger.created_at < end)
    journey_money = CreditLedger.reason.in_((LedgerReason.JOURNEY_CHARGE, LedgerReason.JOURNEY_REFUND))
    added = db.scalar(select(func.coalesce(func.sum(CreditLedger.delta), 0))
                      .where(*ledger_in_view, CreditLedger.reason == LedgerReason.TOP_UP)) or 0
    net_journeys = db.scalar(select(func.coalesce(func.sum(CreditLedger.delta), 0))
                             .where(*ledger_in_view, journey_money)) or 0
    journeys_in_period = (in_divs(Journey.division_id), Journey.journey_date >= date_from,
                          Journey.journey_date <= date_to)
    open_complaint = (in_divs(Complaint.division_id), Complaint.status != ComplaintStatus.COMPLETED)

    totals = dict(
        offices=len(client_ids),
        headquarters=kinds.get(DivisionKind.HEADQUARTERS, 0),
        stations=kinds.get(DivisionKind.STATION, 0),
        users_active=count(User, *users_live, User.status == UserStatus.ACTIVE),
        users_inactive=count(User, *users_live, User.status == UserStatus.INACTIVE),
        journeys_active=count(Journey, in_divs(Journey.division_id), state_clause(JourneyState.ACTIVE, today)),
        journeys_scheduled=count(Journey, in_divs(Journey.division_id), state_clause(JourneyState.SCHEDULED, today)),
        journeys=count(Journey, *journeys_in_period),
        journeys_cancelled=count(Journey, *journeys_in_period, Journey.status == JourneyStatus.CANCELLED),
        attendance=in_period(Attendance, Attendance.device_timestamp),
        inspections=in_period(Inspection, Inspection.device_timestamp),
        passenger_feedback=in_period(PassengerFeedback, PassengerFeedback.server_timestamp,
                                     PassengerFeedback.status.in_(COUNTED)),
        railway_feedback=in_period(RailwayFeedback, RailwayFeedback.server_timestamp,
                                   RailwayFeedback.verification_status != VerificationStatus.REJECTED.value),
        complaints=in_period(Complaint, Complaint.server_timestamp),
        complaints_open=count(Complaint, *open_complaint),
        complaints_overdue=count(Complaint, *open_complaint, Complaint.due_at < now),
        credit_balance=db.scalar(select(func.coalesce(func.sum(Client.credit_balance), 0))
                                 .where(Client.id.in_(client_ids))) or 0,
        credits_added=int(added),
        credits_spent=int(-net_journeys),
    )

    # One row per India date in the period, zero-filled, for the charts.
    days = [date_from + timedelta(days=i) for i in range((date_to - date_from).days + 1)]
    daily = {d.isoformat(): dict(date=d, journeys=0, attendance=0, inspections=0, passenger_feedback=0,
                                 railway_feedback=0, complaints=0) for d in days}

    def by_day(key, model, ts_col, *extra):
        day = ist_date_text(db, ts_col)
        rows = db.execute(select(day, func.count()).where(in_divs(model.division_id), ts_col >= start,
                                                          ts_col < end, *extra).group_by(day))
        for d, n in rows:
            if d in daily:
                daily[d][key] = n

    by_day("attendance", Attendance, Attendance.device_timestamp)
    by_day("inspections", Inspection, Inspection.device_timestamp)
    by_day("passenger_feedback", PassengerFeedback, PassengerFeedback.server_timestamp,
           PassengerFeedback.status.in_(COUNTED))
    by_day("railway_feedback", RailwayFeedback, RailwayFeedback.server_timestamp,
           RailwayFeedback.verification_status != VerificationStatus.REJECTED.value)
    by_day("complaints", Complaint, Complaint.server_timestamp)
    jday = date_text(db, Journey.journey_date)
    for d, n in db.execute(select(jday, func.count()).where(*journeys_in_period).group_by(jday)):
        if d in daily:
            daily[d]["journeys"] = n

    by_status = dict(db.execute(select(Complaint.status, func.count()).where(in_divs(Complaint.division_id))
                                .group_by(Complaint.status)).all())
    roles = db.execute(select(Role.id, Role.name, func.count(User.id)).join(User, User.role_id == Role.id)
                       .where(*users_live).group_by(Role.id, Role.name).order_by(Role.id)).all()

    # Per office, within the divisions in view.
    div_client = select(Division.id, Division.client_id).where(Division.id.in_(divisions)).subquery()

    def per_office(model, *where):
        return dict(db.execute(select(div_client.c.client_id, func.count()).select_from(model)
                               .join(div_client, div_client.c.id == model.division_id).where(*where)
                               .group_by(div_client.c.client_id)).all())

    office_divisions = dict(db.execute(select(div_client.c.client_id, func.count())
                                       .group_by(div_client.c.client_id)).all())
    office_users = per_office(User, User.status == UserStatus.ACTIVE)
    office_journeys = per_office(Journey, Journey.journey_date >= date_from, Journey.journey_date <= date_to)
    office_attendance = per_office(Attendance, Attendance.device_timestamp >= start, Attendance.device_timestamp < end)
    office_inspections = per_office(Inspection, Inspection.device_timestamp >= start, Inspection.device_timestamp < end)
    office_open = per_office(Complaint, Complaint.status != ComplaintStatus.COMPLETED)
    office_spent = dict(db.execute(select(CreditLedger.client_id, func.coalesce(func.sum(CreditLedger.delta), 0))
                                   .where(*ledger_in_view, journey_money).group_by(CreditLedger.client_id)).all())
    offices = [dict(client_id=c.id, office_id=c.office_id, name=c.name, status=c.status.value,
                    divisions=office_divisions.get(c.id, 0), users=office_users.get(c.id, 0),
                    journeys=office_journeys.get(c.id, 0), attendance=office_attendance.get(c.id, 0),
                    inspections=office_inspections.get(c.id, 0), complaints_open=office_open.get(c.id, 0),
                    credit_balance=c.credit_balance, credits_spent=int(-office_spent.get(c.id, 0)))
               for c in db.scalars(select(Client).where(Client.id.in_(client_ids)).order_by(Client.name))]

    return dict(
        date_from=date_from, date_to=date_to, totals=totals, daily=list(daily.values()),
        complaints_by_status={k.value: v for k, v in by_status.items()},
        users_by_role=[dict(role_id=r[0], role=r[1], count=r[2]) for r in roles],
        offices=offices,
    )
