import base64
import binascii
import hashlib
import hmac
import secrets
import uuid
from datetime import timedelta
from types import SimpleNamespace

from sqlalchemy import and_, func, or_, select, update
from sqlalchemy.exc import IntegrityError

from app.sqlcompat import is_unique_violation
from sqlalchemy.orm import Session, selectinload

from app.config import get_settings
from app.errors import BusinessRuleViolation, Conflict, Forbidden, NotFound, ServiceUnavailable
from app.models import (
    AuditLog,
    CoachClass,
    FeedbackForm,
    Journey,
    MediaKind,
    OtpChallenge,
    OtpStatus,
    PassengerFeedback,
    PassengerFeedbackRating,
    PassengerFeedbackStatus,
    PnrStatus,
    Question,
    QuestionBank,
    RailwayFeedback,
    RailwayFeedbackRating,
    User,
    UserStatus,
    VerificationStatus,
)
from app.providers.external import PnrProvider, ProviderUnavailable, SmsProvider
from app.services import pnr_cache
from app.schemas.common import PageParams
from app.schemas.feedback import (
    FORM_PDF_MAX,
    FeedbackFormIn,
    OtpVerify,
    PassengerFeedbackComplete,
    PassengerFeedbackStart,
    PnrCheckIn,
    QuestionBankCreate,
    Rating,
    RailwayFeedbackIn,
    VoidIn,
)
from app.schemas.operations import ReviewIn
from app.security.principal import Principal
from app.services import feedback_plan, media
from app.services.common import audit, check_replay, get_or_404, paginate, payload_hash
from app.services.inspections import day_is_open
from app.services.journeys import check_capture_window, get_journey, is_allocated
from app.services.policy import get_policy
from app.services import system_settings
from app.timeutil import today_ist, utcnow

COUNTED = (PassengerFeedbackStatus.VERIFIED, PassengerFeedbackStatus.COMPLETED)

# ---- paper forms (Masters > Feedback forms) ----------------------------------------------------------------


def _form_users(db: Session) -> dict[uuid.UUID, int]:
    """How many question banks in use print on each form."""
    counts: dict[uuid.UUID, int] = {}
    for col in (QuestionBank.form_ac_id, QuestionBank.form_non_ac_id):
        for form_id, n in db.execute(select(col, func.count()).where(col.is_not(None), QuestionBank.is_active.is_(True))
                                     .group_by(col)):
            counts[form_id] = counts.get(form_id, 0) + n
    return counts


def _form_out(form: FeedbackForm, counts: dict[uuid.UUID, int]) -> dict:
    return {"id": form.id, "code": form.code, "name": form.name, "width": float(form.width), "height": float(form.height),
            "layout": form.layout, "bank_count": counts.get(form.id, 0), "updated_at": form.updated_at}


def list_forms(db: Session) -> list[dict]:
    """Every paper form, without its page (any signed-in user: the feedback report prints on them)."""
    counts = _form_users(db)
    return [_form_out(f, counts) for f in db.scalars(select(FeedbackForm).order_by(FeedbackForm.code))]


def form_page(db: Session, form_id: uuid.UUID) -> dict:
    form = get_or_404(db, FeedbackForm, form_id, "Feedback form")
    return {"pdf": base64.b64encode(form.page_pdf).decode()}


def _form_pdf(raw: str) -> bytes:
    try:
        data = base64.b64decode(raw, validate=True)
    except (binascii.Error, ValueError):
        raise BusinessRuleViolation("The form page is not a PDF.", code="form_pdf_invalid") from None
    if not data.startswith(b"%PDF-"):
        raise BusinessRuleViolation("The form page is not a PDF.", code="form_pdf_invalid")
    if len(data) > FORM_PDF_MAX:
        raise BusinessRuleViolation("The form page is larger than 5 MB.", code="form_pdf_too_large")
    return data


def _super_admin(p: Principal) -> None:
    if not p.is_super_admin:
        raise Forbidden("Only Super Admin can change the paper feedback forms", code="permission_denied")


def _unique_code(db: Session, code: str, form_id: uuid.UUID | None = None) -> None:
    same = db.scalar(select(FeedbackForm.id).where(func.lower(FeedbackForm.code) == code.lower()))
    if same is not None and same != form_id:
        raise Conflict(f"A form with code {code} already exists.", code="form_code_taken")


def save_form(db: Session, p: Principal, body: FeedbackFormIn, form_id: uuid.UUID | None = None) -> dict:
    """Adds a form (its page is required) or changes one: its name, layout and, when sent, its page."""
    _super_admin(p)
    _unique_code(db, body.code, form_id)
    fields = dict(code=body.code, name=body.name, layout=body.layout.model_dump(mode="json"), width=body.width,
                  height=body.height)
    if form_id is None:
        if not body.pdf:
            raise BusinessRuleViolation("Upload the form's page (PDF).", code="form_pdf_missing")
        form = FeedbackForm(**fields, page_pdf=_form_pdf(body.pdf))
        db.add(form)
        action = "feedback_form.create"
    else:
        form = get_or_404(db, FeedbackForm, form_id, "Feedback form")
        for k, v in fields.items():
            setattr(form, k, v)
        if body.pdf:
            form.page_pdf = _form_pdf(body.pdf)
        form.updated_at = utcnow()
        action = "feedback_form.update"
    db.flush()
    audit(db, actor_id=p.id, action=action, entity=form, division_id=None,
          changes={**body.model_dump(mode="json", exclude={"pdf"}), "page_changed": bool(body.pdf)})
    db.commit()
    db.refresh(form)
    return _form_out(form, _form_users(db))


def delete_form(db: Session, p: Principal, form_id: uuid.UUID) -> None:
    """Only a form no question bank prints on, in use or old (old banks' feedback still prints on theirs)."""
    _super_admin(p)
    form = get_or_404(db, FeedbackForm, form_id, "Feedback form")
    used = db.scalar(select(func.count()).select_from(QuestionBank).where(
        or_(QuestionBank.form_ac_id == form.id, QuestionBank.form_non_ac_id == form.id)))
    if used:
        raise Conflict("Question banks print on this form: give them another form first.", code="form_in_use")
    audit(db, actor_id=p.id, action="feedback_form.delete", entity=form, division_id=None, changes={"code": form.code})
    db.delete(form)
    db.commit()


# ---- question banks ----------------------------------------------------------------------------------------


def create_bank(db: Session, p: Principal, body: QuestionBankCreate) -> QuestionBank:
    if body.division_id is None:
        if not p.is_super_admin:
            raise Forbidden("Only Super Admin can define default question banks", code="permission_denied")
    else:
        p.require("questions.manage", body.division_id)
    bank = QuestionBank(division_id=body.division_id, audience=body.audience, name=body.name, scale_min=body.scale_min,
                        scale_max=body.scale_max, option_labels=body.option_labels, option_scores=body.option_scores, option_emojis=body.option_emojis, is_active=False,
                        **_bank_forms(db, body),
                        questions=[Question(position=i, **q.model_dump(exclude={"id"})) for i, q in enumerate(body.questions, 1)])
    db.add(bank)
    db.flush()
    audit(db, actor_id=p.id, action="question_bank.create", entity=bank, division_id=body.division_id, changes=body.model_dump(mode="json"))
    db.commit()
    return bank


def _bank_forms(db: Session, body: QuestionBankCreate) -> dict:
    """The bank's paper forms, each checked to exist."""
    out = {}
    for key in ("form_ac_id", "form_non_ac_id"):
        form_id = getattr(body, key)
        if form_id is not None and db.get(FeedbackForm, form_id) is None:
            raise BusinessRuleViolation("That paper form no longer exists.", code="form_not_found")
        out[key] = form_id
    return out


def _require_bank_manager(p: Principal, bank: QuestionBank) -> None:
    if bank.division_id is None:
        if not p.is_super_admin:
            raise Forbidden("Only Super Admin can change default question banks", code="permission_denied")
    else:
        p.require("questions.manage", bank.division_id)


def _bank_used(db: Session, bank_id: uuid.UUID) -> bool:
    return any(db.scalar(select(func.count()).select_from(m).where(m.bank_id == bank_id))
               for m in (PassengerFeedback, RailwayFeedback))


def _answered_questions(db: Session, bank: QuestionBank) -> set[uuid.UUID]:
    ids = [q.id for q in bank.questions]
    if not ids:
        return set()
    return {*db.scalars(select(PassengerFeedbackRating.question_id).where(PassengerFeedbackRating.question_id.in_(ids))),
            *db.scalars(select(RailwayFeedbackRating.question_id).where(RailwayFeedbackRating.question_id.in_(ids)))}


def _station_bank(db: Session, bank_id: uuid.UUID) -> QuestionBank:
    """A station's or a default bank. A train's own bank is not one: it is managed in Train Master only."""
    bank = get_or_404(db, QuestionBank, bank_id, "Question bank")
    if bank.train_id is not None:
        raise NotFound("Question bank not found: a train's own bank is changed in Train Master", code="train_bank")
    return bank


def update_bank(db: Session, p: Principal, bank_id: uuid.UUID, body: QuestionBankCreate) -> QuestionBank:
    """Edit a bank in place: name, answer faces and questions (the audience and the station stay). A question
    sent with its id is changed and keeps its answers; one without an id is added; one left out is removed.
    Feedback already given keeps meaning what it meant: a question somebody answered cannot be removed or
    given another answer type, and the number of faces cannot change once feedback was given on the bank."""
    bank = _station_bank(db, bank_id)
    _require_bank_manager(p, bank)
    _edit_bank(db, bank, body)
    audit(db, actor_id=p.id, action="question_bank.update", entity=bank, division_id=bank.division_id,
          changes=body.model_dump(mode="json"))
    db.commit()
    db.refresh(bank)
    return bank


def _edit_bank(db: Session, bank: QuestionBank, body: QuestionBankCreate) -> None:
    """update_bank's changes, without rights, audit or commit (shared with a train's own bank)."""
    answered = _answered_questions(db, bank)
    if answered and (body.scale_min, body.scale_max) != (bank.scale_min, bank.scale_max):
        raise BusinessRuleViolation("Feedback was already given with these answer faces, so their number cannot change. "
                                    "You can still rename them.", code="bank_faces_in_use")
    current = {q.id: q for q in bank.questions}
    unknown = [q.id for q in body.questions if q.id is not None and q.id not in current]
    if unknown:
        raise BusinessRuleViolation("A question does not belong to this bank.", code="question_not_in_bank")
    kept = {q.id for q in body.questions if q.id is not None}
    if answered & (set(current) - kept):
        raise BusinessRuleViolation("A question that passengers already answered cannot be removed. Edit its text "
                                    "or untick its coaches instead.", code="question_answered")
    for q in body.questions:
        if q.id in answered and q.answer_type != current[q.id].answer_type:
            raise BusinessRuleViolation("A question that was already answered cannot change its answer type.",
                                        code="question_answered")
    # Positions are unique per bank: move the kept ones out of the way before numbering them again.
    for q in bank.questions:
        q.position += 1000
    db.flush()
    for q in [q for q in bank.questions if q.id not in kept]:
        bank.questions.remove(q)
    db.flush()
    for i, q in enumerate(body.questions, 1):
        fields = q.model_dump(exclude={"id"})
        if q.id is None:
            bank.questions.append(Question(position=i, **fields))
        else:
            for k, v in fields.items():
                setattr(current[q.id], k, v)
            current[q.id].position = i
    bank.name, bank.scale_min, bank.scale_max = body.name, body.scale_min, body.scale_max
    bank.option_labels, bank.option_scores, bank.option_emojis = body.option_labels, body.option_scores, body.option_emojis
    for k, v in _bank_forms(db, body).items():
        if k in body.model_fields_set:  # a bank sent without its forms (an older app) keeps them
            setattr(bank, k, v)
    bank.updated_at = utcnow()  # the phones pick the change up on their next sync


def deactivate_bank(db: Session, p: Principal, bank_id: uuid.UUID) -> QuestionBank:
    """Stop using a bank. Its station falls back to the default bank (a default bank: stations without their own
    bank have none until another is activated)."""
    bank = _station_bank(db, bank_id)
    _require_bank_manager(p, bank)
    bank.is_active = False
    bank.updated_at = utcnow()
    audit(db, actor_id=p.id, action="question_bank.deactivate", entity=bank, division_id=bank.division_id)
    db.commit()
    return bank


def delete_bank(db: Session, p: Principal, bank_id: uuid.UUID) -> None:
    """Delete a bank nobody answered. A bank in use is deactivated first; one with feedback stays (the feedback
    points at its questions) and can only be deactivated."""
    bank = _station_bank(db, bank_id)
    _require_bank_manager(p, bank)
    if bank.is_active:
        raise Conflict("Deactivate the bank before deleting it.", code="bank_active")
    if _bank_used(db, bank.id):
        raise Conflict("Feedback was given on this bank, so it is kept for the reports. Leave it inactive instead.",
                       code="bank_in_use")
    audit(db, actor_id=p.id, action="question_bank.delete", entity=bank, division_id=bank.division_id,
          changes={"name": bank.name})
    db.delete(bank)
    db.commit()


def activate_bank(db: Session, p: Principal, bank_id: uuid.UUID) -> QuestionBank:
    """Banks are immutable versions; activating one retires the previously active bank for the same scope. A
    train's own bank is not in any station's scope and is left as it is."""
    bank = _station_bank(db, bank_id)
    if bank.division_id is None:
        if not p.is_super_admin:
            raise Forbidden("Only Super Admin can activate default question banks", code="permission_denied")
    else:
        p.require("questions.manage", bank.division_id)
    scope = QuestionBank.division_id.is_(None) if bank.division_id is None else QuestionBank.division_id == bank.division_id
    db.execute(update(QuestionBank).where(scope, QuestionBank.train_id.is_(None), QuestionBank.audience == bank.audience,
                                          QuestionBank.id != bank.id)
               .values(is_active=False))
    bank.is_active = True
    audit(db, actor_id=p.id, action="question_bank.activate", entity=bank, division_id=bank.division_id)
    db.commit()
    return bank


def _use_everywhere(db: Session, p: Principal, src: QuestionBank) -> QuestionBank:
    """All stations: the bank (or a default copy of a station's bank) becomes the active default, and every
    station's own active bank of the audience is switched off so they all fall back to it."""
    if not p.is_super_admin:
        raise Forbidden("Only Super Admin can use a bank at every station", code="permission_denied")
    bank = src
    if src.division_id is not None:
        bank = _copy_bank(src, None)
        db.add(bank)
        db.flush()
    db.execute(update(QuestionBank).where(QuestionBank.audience == src.audience, QuestionBank.id != bank.id,
                                          QuestionBank.is_active.is_(True), QuestionBank.train_id.is_(None))
               .values(is_active=False, updated_at=utcnow()))
    db.flush()
    bank.is_active = True
    bank.updated_at = utcnow()
    audit(db, actor_id=p.id, action="question_bank.assign", entity=bank, division_id=None,
          changes={"from_bank": str(src.id), "all_stations": True})
    db.commit()
    return bank


def _copy_bank(src: QuestionBank, division_id: uuid.UUID | None) -> QuestionBank:
    return QuestionBank(division_id=division_id, audience=src.audience, name=src.name, scale_min=src.scale_min,
                        scale_max=src.scale_max, option_labels=src.option_labels, option_scores=src.option_scores,
                        option_emojis=src.option_emojis,
                        form_ac_id=src.form_ac_id, form_non_ac_id=src.form_non_ac_id, is_active=False, questions=[
                            Question(position=q.position, text_en=q.text_en, text_hi=q.text_hi, applies_ac=q.applies_ac,
                                     applies_non_ac=q.applies_non_ac, applies_gen=q.applies_gen, required=q.required,
                                     psi_weight=q.psi_weight, answer_type=q.answer_type,
                                     options=list(q.options) if q.options else None,
                                     remarks_on_not_attended=q.remarks_on_not_attended,
                                     remarks_on_values=list(q.remarks_on_values) if q.remarks_on_values else None)
                            for q in src.questions])


def assign_bank(db: Session, p: Principal, bank_id: uuid.UUID, division_ids: list[uuid.UUID],
                all_stations: bool = False) -> list[QuestionBank]:
    """Use a bank at the given stations: each gets its own copy (same questions and options), made active
    there, retiring that station's previously active bank of the same audience. Ratings already given stay
    on the bank they were answered on. all_stations: see _use_everywhere."""
    src = _station_bank(db, bank_id)
    if src.division_id is not None and not p.can_access_division(src.division_id):
        raise Forbidden("Outside your authorized divisions", code="division_forbidden")
    if all_stations:
        return [_use_everywhere(db, p, src)]
    out = []
    for did in dict.fromkeys(division_ids):
        p.require("questions.manage", did)
        # the station's own bank only: a train's own bank of that station stays in use on its train
        db.execute(update(QuestionBank).where(QuestionBank.division_id == did, QuestionBank.train_id.is_(None),
                                              QuestionBank.audience == src.audience)
                   .values(is_active=False))
        if src.division_id == did:
            src.is_active = True
            out.append(src)
            continue
        copy = _copy_bank(src, did)
        db.add(copy)
        db.flush()
        copy.is_active = True
        db.flush()
        audit(db, actor_id=p.id, action="question_bank.assign", entity=copy, division_id=did, changes={"from_bank": str(src.id)})
        out.append(copy)
    db.commit()
    return out


def list_banks(db: Session, p: Principal, division_id: uuid.UUID | None, everything: bool = False,
               trains: bool = False) -> list[QuestionBank]:
    """One division's banks, the default ones, or (everything) the default banks and those of every station the
    caller can see, newest first. A train's own banks are left out (Train Master shows them) unless `trains`:
    the feedback screens look up the bank a record was answered on."""
    stmt = select(QuestionBank).options(selectinload(QuestionBank.questions)).order_by(QuestionBank.created_at.desc())
    if not trains:
        stmt = stmt.where(QuestionBank.train_id.is_(None))
    if everything:
        if not p.is_super_admin:
            stmt = stmt.where(or_(QuestionBank.division_id.is_(None), QuestionBank.division_id.in_(p.scope_divisions())))
    elif division_id is None:
        stmt = stmt.where(QuestionBank.division_id.is_(None))
    else:
        if not p.can_access_division(division_id):
            raise Forbidden("Outside your authorized divisions", code="division_forbidden")
        stmt = stmt.where(QuestionBank.division_id == division_id)
    return list(db.scalars(stmt))


def active_bank(db: Session, division_id: uuid.UUID, audience: str,
                train_ids: tuple[uuid.UUID | None, ...] = ()) -> QuestionBank:
    """The bank asked: the train's own (Train Master; the first of train_ids that has one), else the station's,
    else the default one. Railway officials are asked the passenger questions of the coach (AC, non-AC, general)
    unless a railway bank is in use, as before: every railway bank comes before any passenger bank."""
    trains = [t for t in dict.fromkeys(train_ids) if t is not None]
    for kind in dict.fromkeys((audience, "passenger")):
        live = (QuestionBank.audience == kind, QuestionBank.is_active.is_(True))
        for train_id in trains:
            bank = db.scalar(select(QuestionBank).where(QuestionBank.train_id == train_id, *live))
            if bank is not None:
                return bank
        for scope in (QuestionBank.division_id == division_id, QuestionBank.division_id.is_(None)):
            bank = db.scalar(select(QuestionBank).where(scope, QuestionBank.train_id.is_(None), *live))
            if bank is not None:
                return bank
    raise BusinessRuleViolation(f"No active {audience} question bank is configured", code="no_question_bank")


def journey_bank(db: Session, j: Journey, audience: str) -> QuestionBank:
    """The bank of a journey's feedback, both directions: its train's own bank, else its return train's, else the
    station's, else the default (active_bank)."""
    return active_bank(db, j.division_id, audience, (j.train_id, j.linked_train_id))


# ---- a train's own question bank (Train Master) -------------------------------------------------------------


def _bank_train(db: Session, p: Principal, train_id: uuid.UUID, *, write: bool):
    from app.services.trains import get_train  # late: trains imports services that import this module

    train = get_train(db, p, train_id, "trains.read")
    p.require("questions.manage", train.division_id)
    if write and train.deleted_at is not None:
        raise NotFound("This train is deleted", code="train_deleted")
    return train


def _train_bank(db: Session, train_id: uuid.UUID, audience: str) -> QuestionBank | None:
    return db.scalar(select(QuestionBank).options(selectinload(QuestionBank.questions)).where(
        QuestionBank.train_id == train_id, QuestionBank.audience == audience, QuestionBank.is_active.is_(True)))


def train_banks(db: Session, p: Principal, train_id: uuid.UUID) -> list[QuestionBank]:
    """The train's own banks in use (passenger, railway): none when its feedback asks the station's questions."""
    train = _bank_train(db, p, train_id, write=False)
    return [b for b in (_train_bank(db, train.id, a) for a in ("passenger", "railway")) if b is not None]


def save_train_bank(db: Session, p: Principal, train_id: uuid.UUID, audience: str, body: QuestionBankCreate) -> QuestionBank:
    """Sets the train's own bank for an audience: the one in use is edited in place (its answered questions keep
    their answers, as on the Question Banks page), else a new one is made and used. Only this train changes: its
    station's bank and other trains' stay as they are."""
    train = _bank_train(db, p, train_id, write=True)
    if body.audience != audience:
        raise BusinessRuleViolation("The bank's audience does not match", code="audience_mismatch")
    bank = _train_bank(db, train.id, audience)
    if bank is not None:
        _edit_bank(db, bank, body)
        action = "question_bank.train_update"
    else:
        bank = QuestionBank(division_id=train.division_id, train_id=train.id, audience=audience, name=body.name,
                            scale_min=body.scale_min, scale_max=body.scale_max, option_labels=body.option_labels,
                            option_scores=body.option_scores, option_emojis=body.option_emojis, is_active=True, **_bank_forms(db, body),
                            questions=[Question(position=i, **q.model_dump(exclude={"id"}))
                                       for i, q in enumerate(body.questions, 1)])
        db.add(bank)
        action = "question_bank.train_create"
    db.flush()
    audit(db, actor_id=p.id, action=action, entity=bank, division_id=train.division_id,
          changes={"train_no": train.train_no, **body.model_dump(mode="json")})
    db.commit()
    db.refresh(bank)
    return bank


def remove_train_bank(db: Session, p: Principal, train_id: uuid.UUID, audience: str) -> None:
    """The train asks its station's questions again. Its bank is switched off, not deleted: feedback may point at
    it, and a phone learns that a bank stopped only from the bank itself (a deleted row never syncs)."""
    train = _bank_train(db, p, train_id, write=True)
    bank = _train_bank(db, train.id, audience)
    if bank is None:
        raise NotFound(f"Train {train.train_no} has no {audience} question bank of its own")
    bank.is_active = False
    bank.updated_at = utcnow()  # the phones stop using it on their next sync
    audit(db, actor_id=p.id, action="question_bank.train_remove", entity=bank, division_id=train.division_id,
          changes={"train_no": train.train_no, "name": bank.name})
    db.commit()


def applicable(bank: QuestionBank, coach_class: CoachClass | None) -> list[Question]:
    if coach_class is None:
        return list(bank.questions)
    return [q for q in bank.questions if applies_to(q, coach_class)]


def applies_to(q: Question, coach_class: CoachClass) -> bool:
    if coach_class == CoachClass.AC:
        return q.applies_ac
    if coach_class == CoachClass.GEN:
        return q.applies_gen
    return q.applies_non_ac


def _answer_problem(bank: QuestionBank, q: Question, r: Rating) -> str | None:
    """Why an answer does not fit its question's type, or None when it does."""
    kind = q.answer_type or "rating"
    n = len(q.options or [])
    # A remark (text) goes only with a rating. It is kept even if the question no longer asks for remarks: feedback
    # taken offline may arrive after the bank was edited, and refusing it would lose the whole feedback.
    if r.text is not None and r.value is not None and kind != "rating":
        return "only a rating answer carries remarks"
    if kind == "rating":
        if r.value is None or not bank.scale_min <= r.value <= bank.scale_max:
            return f"rating must be between {bank.scale_min} and {bank.scale_max}"
    elif kind == "choice":
        if r.value is None or not 1 <= r.value <= n:
            return f"pick one of the {n} options"
    elif kind == "checkbox":
        if not r.choices or any(not 1 <= c <= n for c in r.choices):
            return f"tick at least one of the {n} options"
    elif kind == "text":
        if not r.text:
            return "write an answer"
    return None


def _validate_ratings(bank: QuestionBank, coach_class: CoachClass | None, ratings: list[Rating]) -> None:
    questions = {q.id: q for q in applicable(bank, coach_class)}
    unknown = [str(r.question_id) for r in ratings if r.question_id not in questions]
    if unknown:
        raise BusinessRuleViolation("Ratings for questions that do not apply", code="invalid_question", details=unknown)
    missing = [str(qid) for qid, q in questions.items() if q.required and qid not in {r.question_id for r in ratings}]
    if missing:
        raise BusinessRuleViolation("Required questions not rated", code="missing_rating", details=missing)
    bad = {str(r.question_id): why for r in ratings if (why := _answer_problem(bank, questions[r.question_id], r))}
    if bad:
        if all(questions[uuid.UUID(k)].answer_type in (None, "rating") for k in bad):
            raise BusinessRuleViolation(f"Ratings must be between {bank.scale_min} and {bank.scale_max}", code="rating_range",
                                        details=list(bad))
        raise BusinessRuleViolation("Some answers do not fit their question", code="invalid_answer", details=bad)


def _answer_rows(model, ratings: list[Rating]) -> list:
    return [model(question_id=r.question_id, value=r.value, choices=r.choices, answer_text=r.text) for r in ratings]


def _answer_key(r) -> tuple:
    """Comparable form of a stored answer (answer_text) or a submitted one (text), for idempotent replays."""
    text = r.answer_text if isinstance(r, (PassengerFeedbackRating, RailwayFeedbackRating)) else r.text
    return (str(r.question_id), r.value if r.value is not None else -1, tuple(r.choices or ()), text or "")


# ---- shared checks -----------------------------------------------------------------------------------------


def _require_journey_staff(db: Session, p: Principal, j: Journey) -> None:
    if not (j.supervisor_id == p.id or is_allocated(db, j.id, p.id) or p.has("feedback.review", j.division_id)):
        raise Forbidden("Only journey staff may collect feedback for this journey", code="not_journey_staff")


def _coach(j: Journey, code: str):
    coach = next((c for c in j.coaches if c.code == code), None)
    if coach is None:
        raise BusinessRuleViolation("Coach is not part of this journey", code="unknown_coach")
    return coach


def _load_feedback(db: Session, p: Principal, feedback_id: uuid.UUID, *, for_update: bool = False) -> PassengerFeedback:
    stmt = select(PassengerFeedback).where(PassengerFeedback.id == feedback_id)
    if for_update:
        stmt = stmt.with_for_update()
    fb = db.scalar(stmt)
    if fb is None or not p.can_access_division(fb.division_id):
        raise NotFound("Feedback not found")
    if fb.collected_by_id != p.id and not p.has("feedback.read", fb.division_id):
        raise NotFound("Feedback not found")
    return fb


def _require_collector(p: Principal, fb: PassengerFeedback) -> None:
    if fb.collected_by_id != p.id:
        raise Forbidden("Only the collecting staff member can continue this feedback", code="not_collector")


def _pnr_ok(fb: PassengerFeedback) -> bool:
    """The PNR lets the feedback through: valid, not checked, or re-checked later (a re-check that finds it invalid
    voids the feedback; one it keeps carries on)."""
    return fb.pnr_status in (PnrStatus.VALID, PnrStatus.NOT_REQUIRED) or fb.repnr_check == 1


def _maybe_verified(fb: PassengerFeedback) -> None:
    pnr_ok = _pnr_ok(fb)
    otp_ok = fb.otp_status in (OtpStatus.VERIFIED, OtpStatus.NOT_REQUIRED)
    if fb.status == PassengerFeedbackStatus.DRAFT and pnr_ok and otp_ok:
        fb.status = PassengerFeedbackStatus.VERIFIED
        fb.verified_at = utcnow()


def _duplicate_checks(db: Session, fb_id: uuid.UUID, journey_id: uuid.UUID, pnr: str | None, mobile: str, feedback_date,
                      coach_code: str, day: int, per_coach_day: int | None) -> None:
    counted = PassengerFeedback.status.in_(COUNTED)
    others = (PassengerFeedback.journey_id == journey_id, PassengerFeedback.id != fb_id, counted)
    if pnr and db.scalar(select(func.count()).where(*others, PassengerFeedback.pnr == pnr)):
        raise Conflict("Feedback already recorded for this PNR on this journey", code="duplicate_pnr")
    if db.scalar(select(func.count()).where(*others, PassengerFeedback.mobile == mobile,
                                            PassengerFeedback.feedback_date == feedback_date)):
        raise Conflict("Feedback already recorded from this mobile today on this journey", code="duplicate_mobile")
    if per_coach_day and db.scalar(select(func.count()).where(*others, PassengerFeedback.coach_code == coach_code,
                                                             PassengerFeedback.journey_day == day)) >= per_coach_day:
        raise Conflict("Feedback limit reached for this coach and day", code="coach_day_limit")


def _reject_staff_mobile(db: Session, mobile: str) -> None:
    if db.scalar(select(User.id).where(User.mobile == mobile, User.status != UserStatus.DELETED)):
        raise BusinessRuleViolation("Staff mobile numbers cannot give passenger feedback", code="staff_mobile")


def _change_mobile(db: Session, p: Principal, fb: PassengerFeedback, mobile: str) -> None:
    """The collector corrected the passenger's number before a resend (already checked by send_otp)."""
    before = fb.mobile_masked
    fb.mobile = mobile
    audit(db, actor_id=p.id, action="feedback.passenger.mobile_changed", entity=fb, division_id=fb.division_id,
          changes={"mobile_masked": [before, fb.mobile_masked]})


def _check_round(db: Session, j: Journey, body: PassengerFeedbackStart) -> None:
    """A round must be one of the train's rounds, and a coach whose round already has every feedback Train
    Master asks for takes no more in it."""
    if body.round_no is None:
        return
    rounds, target = j.train.feedback_rounds, j.train.feedback_round_target
    if rounds and body.round_no > rounds:
        raise BusinessRuleViolation(f"This train has {rounds} feedback round{'s' if rounds > 1 else ''}",
                                    code="unknown_round")
    if target and db.scalar(select(func.count()).where(
            PassengerFeedback.journey_id == j.id, PassengerFeedback.id != body.id,
            PassengerFeedback.status.in_(COUNTED), PassengerFeedback.coach_code == body.coach_code,
            PassengerFeedback.round_no == body.round_no)) >= target:
        raise Conflict(f"Round {body.round_no} of coach {body.coach_code} already has its {target} feedback"
                       f"{'s' if target > 1 else ''}", code="round_complete")


def direction_name(train, direction: int) -> str:
    """Up or Down, as Train Master calls the originating train (Train.outbound_down) and its return."""
    return "Down" if (direction == feedback_plan.OUTBOUND) == bool(train.outbound_down) else "Up"


def _lock_journey(db: Session, journey_id: uuid.UUID) -> None:
    """Holds the journey row until commit, so two collectors in one coach cannot both take its last feedback.
    Taken before any feedback row, the order every journey write uses."""
    db.execute(select(Journey.id).where(Journey.id == journey_id).with_for_update())


def _check_coach_full(db: Session, j: Journey, fb_id: uuid.UUID, coach_code: str, direction: int | None,
                      journey_day: int) -> None:
    """A coach takes no more feedback in a direction once it has every one Train Master asks for there (the
    thumbs on the Feedback page, the D1, D2, ... columns of the reports). The phone only shows the slots; this
    is the check, made when a feedback starts and again when it is submitted. Only completed feedback holds a
    slot, as on the phone: one left part way is voided. The caller holds the journey lock (_lock_journey)."""
    per_dir = feedback_plan.per_direction(j.train)
    if not per_dir:
        return
    taken = db.scalars(select(PassengerFeedback).where(
        PassengerFeedback.journey_id == j.id, PassengerFeedback.id != fb_id, PassengerFeedback.coach_code == coach_code,
        PassengerFeedback.status == PassengerFeedbackStatus.COMPLETED)).all()
    full = feedback_plan.coach_direction_full(j, taken, per_dir, direction, journey_day)
    if full is not None:
        raise Conflict(f"Coach {coach_code} already has its {per_dir} {direction_name(j.train, full)} feedback"
                       f"{'s' if per_dir > 1 else ''}", code="coach_full", details={"direction": full})


UNFINISHED = (PassengerFeedbackStatus.DRAFT, PassengerFeedbackStatus.VERIFIED)
NOT_FINISHED = "Not finished: left before the feedback was submitted"


def _void_unfinished(db: Session, p: Principal, journey_id: uuid.UUID, keep: uuid.UUID) -> None:
    """A feedback is kept only once it is complete: one the collector left part way (a draft, or verified with
    no answers yet) is voided when they start the next one on the journey, so it never holds a PNR, a mobile
    number or a coach slot."""
    for fb in db.scalars(select(PassengerFeedback).where(
            PassengerFeedback.journey_id == journey_id, PassengerFeedback.collected_by_id == p.id,
            PassengerFeedback.id != keep, PassengerFeedback.status.in_(UNFINISHED)).with_for_update()):
        audit(db, actor_id=p.id, action="feedback.passenger.void", entity=fb, division_id=fb.division_id,
              changes={"from": fb.status, "reason": NOT_FINISHED})
        fb.status = PassengerFeedbackStatus.VOID
        fb.void_reason = NOT_FINISHED


def _commit_transition(db: Session) -> None:
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        if is_unique_violation(exc):
            raise Conflict("Another verified feedback already uses this PNR or mobile", code="duplicate_feedback") from exc
        raise


# ---- passenger workflow ------------------------------------------------------------------------------------


def start_passenger(db: Session, p: Principal, body: PassengerFeedbackStart) -> tuple[PassengerFeedback, bool]:
    digest = payload_hash(body)
    if (existing := check_replay(db, PassengerFeedback, body.id, digest, "collected_by_id", p.id)) is not None:
        return existing, True
    j = get_journey(db, p, body.journey_id, for_update=True)  # serialises the coach limit (_check_coach_full)
    p.require("feedback.collect", j.division_id)
    _require_journey_staff(db, p, j)
    _void_unfinished(db, p, j.id, body.id)
    policy = get_policy(db, j.division_id)
    captured_on = check_capture_window(j, body.device_timestamp, policy.attendance_late_grace_days)
    coach = _coach(j, body.coach_code)
    if body.journey_day > j.operational_days or not day_is_open(j, body.journey_day, captured_on):
        raise BusinessRuleViolation("Feedback is not open for this journey day", code="day_not_open")
    # Train Master: feedback switched off for the train, or a day outside its collection window.
    if not j.train.feedback_enabled:
        raise BusinessRuleViolation("Passenger feedback is turned off for this train in Train Master",
                                    code="feedback_disabled")
    if not feedback_plan.in_window(j.train, body.journey_day):
        raise BusinessRuleViolation("Train Master does not collect passenger feedback on this journey day",
                                    code="day_outside_window")
    _check_round(db, j, body)
    # General (unreserved) coaches have no PNR: the ticket number and seat number are asked instead, kept as
    # typed and not checked, and a PNR sent for one is ignored. Reserved coaches keep the division's PNR policy
    # and have no ticket number.
    general = coach.classification == CoachClass.GEN
    if general:
        if not (body.ticket_no or "").strip():
            raise BusinessRuleViolation("Ticket number is required in a general coach", code="ticket_required")
        if not (body.seat_no or "").strip():
            raise BusinessRuleViolation("Seat number is required in a general coach", code="seat_required")
        body = body.model_copy(update={"pnr": None, "ticket_no": body.ticket_no.strip()})
    else:
        body = body.model_copy(update={"ticket_no": None})
    pnr_required = policy.passenger_pnr_required and not general
    if pnr_required and not body.pnr:
        raise BusinessRuleViolation("PNR is required", code="pnr_required")
    _reject_staff_mobile(db, body.mobile)
    _duplicate_checks(db, body.id, j.id, body.pnr, body.mobile, captured_on, coach.code, body.journey_day,
                      policy.passenger_feedback_per_coach_day)
    bank = journey_bank(db, j, "passenger")
    day = feedback_plan.day_info(j, body.journey_day)
    if body.round_no is None:  # a round has its own target (_check_round)
        _check_coach_full(db, j, body.id, coach.code, day["direction"], body.journey_day)
    # Master settings (Super Admin, app-wide) override the division: with PNR fetching off the PNR is kept, not
    # checked now, and flagged for the scheduled re-check (repnr_check 0); with SMS off the OTP is still asked
    # but no code is sent, and any code the collector types is accepted and kept (temp_otp).
    master = system_settings.get_master(db)
    pnr_checked = pnr_required and master.pnr_fetch_enabled
    otp_asked = policy.passenger_otp_required
    fb = PassengerFeedback(
        **body.model_dump(), division_id=j.division_id, bank_id=bank.id, coach_class=coach.classification,
        direction=day["direction"], train_no=day["train_nos"][0] if len(day["train_nos"]) == 1 else None,
        coach_source="selected",
        feedback_date=captured_on, collected_by_id=p.id, payload_hash=digest, status=PassengerFeedbackStatus.DRAFT,
        pnr_status=PnrStatus.PENDING if pnr_checked else PnrStatus.NOT_REQUIRED,
        otp_status=OtpStatus.NOT_SENT if otp_asked else OtpStatus.NOT_REQUIRED,
        repnr_check=0 if pnr_required and body.pnr and not pnr_checked else None,
    )
    _maybe_verified(fb)
    db.add(fb)
    db.flush()
    audit(db, actor_id=p.id, action="feedback.passenger.start", entity=fb, division_id=j.division_id,
          changes={"coach": fb.coach_code, "day": fb.journey_day, "pnr_status": fb.pnr_status, "otp_status": fb.otp_status})
    _commit_transition(db)
    return fb, False


def verify_pnr(db: Session, p: Principal, provider: PnrProvider, feedback_id: uuid.UUID) -> PassengerFeedback:
    """Checks the PNR with the provider (RapidAPI) and matches the ticket to the journey: its train is one
    running on the feedback day, its date falls on that train's leg, its stations are on that leg's route
    and in order, and its coach is the coach the feedback is taken in. A ticket for another coach is refused:
    the feedback never moves to another coach. Nothing is guessed: what the provider does not return is not
    checked. The collector normally checks the PNR first (check_pnr), before the record exists."""
    fb = _load_feedback(db, p, feedback_id, for_update=True)
    _require_collector(p, fb)
    if fb.status != PassengerFeedbackStatus.DRAFT or fb.pnr_status != PnrStatus.PENDING:
        raise BusinessRuleViolation("PNR verification is not pending for this feedback", code="invalid_state")
    if not system_settings.pnr_fetch_enabled(db):
        # Switched off app-wide after this record was started: the PNR stays on it, unchecked for now and
        # flagged for the scheduled re-check.
        fb.pnr_status = PnrStatus.NOT_REQUIRED
        fb.repnr_check = 0 if fb.pnr else None
        _maybe_verified(fb)
        audit(db, actor_id=p.id, action="feedback.passenger.pnr", entity=fb, division_id=fb.division_id,
              changes={"pnr_status": fb.pnr_status, "reason": "pnr_fetch_disabled"})
        _commit_transition(db)
        return fb
    j = db.get(Journey, fb.journey_id)
    policy = get_policy(db, fb.division_id)
    try:
        result = pnr_cache.lookup(db, provider, fb.pnr)  # stored answer while fresh, else RailRadar -> RapidAPI
    except ProviderUnavailable as exc:
        _record_outage(db, p, fb, "feedback.passenger.pnr_unavailable", exc)
        # the provider's reason (never the PNR or the key) so the collector can tell "switched off" from "down"
        raise ServiceUnavailable(f"PNR service unavailable: {str(exc)[:200]}. Feedback remains pending",
                                 code="pnr_unavailable") from exc

    match = match_pnr(j, fb, result, policy)
    reason = match["reason"]
    fb.pnr_checked_at = utcnow()
    fb.pnr_details = _pnr_details(result, match)
    if result.found:
        fb.pnr_journey_date = result.journey_date
        fb.boarding_code = result.boarding_code or result.from_code
        fb.alighting_code = result.alighting_code
        _store_ticket(fb, result)
    if reason:
        fb.pnr_status = PnrStatus.INVALID
        fb.status = PassengerFeedbackStatus.VOID
        fb.void_reason = reason
    else:
        fb.pnr_status = PnrStatus.VALID
        fb.train_no = match["train_no"]
        fb.direction = match["direction"] or fb.direction
        fb.coach_verified = match["coach_verified"]
        if match["berth"] and not fb.seat_no:
            fb.seat_no = match["berth"][:10]  # from the ticket, only where staff left it empty
        _maybe_verified(fb)
    audit(db, actor_id=p.id, action="feedback.passenger.pnr", entity=fb, division_id=fb.division_id,
          changes={"pnr_status": fb.pnr_status, "reason": reason, "coach_source": fb.coach_source,
                   "coach_verified": fb.coach_verified, "checks": match["checks"]})
    _commit_transition(db)
    return fb


def check_pnr(db: Session, p: Principal, provider: PnrProvider, body: PnrCheckIn) -> dict:
    """Checks a PNR against the journey, coach and day the collector picked, before any feedback is created
    (the blue "Save & Generate Verification Code" button). Nothing is stored except the provider's answer,
    which verify_pnr then reads again without asking the provider. A ticket for another coach is refused here,
    so a passenger is never asked for an OTP in the wrong coach."""
    j = get_journey(db, p, body.journey_id)
    p.require("feedback.collect", j.division_id)
    _require_journey_staff(db, p, j)
    coach = _coach(j, body.coach_code)
    if coach.classification == CoachClass.GEN:
        return dict(ok=True, coach_code=coach.code, reason=None)  # a general coach asks no PNR
    policy = get_policy(db, j.division_id)
    taken = db.scalar(select(func.count()).where(PassengerFeedback.journey_id == j.id, PassengerFeedback.pnr == body.pnr,
                                                 PassengerFeedback.status.in_(COUNTED)))
    if taken:
        return dict(ok=False, coach_code=coach.code, reason="Feedback already recorded for this PNR on this journey")
    if not system_settings.pnr_fetch_enabled(db):
        return dict(ok=True, skipped=True, coach_code=coach.code, reason=None)
    try:
        result = pnr_cache.lookup(db, provider, body.pnr)
    except ProviderUnavailable as exc:
        db.rollback()
        raise ServiceUnavailable(f"PNR service unavailable: {str(exc)[:200]}. Try again in a moment",
                                 code="pnr_unavailable") from exc
    probe = SimpleNamespace(coach_code=coach.code, journey_day=body.journey_day, feedback_date=today_ist())
    match = match_pnr(j, probe, result, policy)
    db.commit()  # keeps the provider's answer (pnr_cache) for verify_pnr
    return dict(ok=match["reason"] is None, reason=match["reason"], coach_code=coach.code,
                ticket_coaches=match["ticket_coaches"], checks=match["checks"])


RECHECK_AGAIN_AFTER = timedelta(minutes=10)


def _to_recheck(journey_id: uuid.UUID | None):
    """The feedback the PNR re-check takes: what still waits for it, and completed feedback an earlier re-check found
    invalid but kept (not voided), unless that was minutes ago. Those of an ended journey only when it is asked for
    (journey_id): the railway may have dropped the PNR, and the scheduled run would ask about it for ever."""
    kept = and_(PassengerFeedback.repnr_check == 1, PassengerFeedback.pnr_status == PnrStatus.INVALID,
                PassengerFeedback.status == PassengerFeedbackStatus.COMPLETED,
                or_(PassengerFeedback.pnr_checked_at.is_(None), PassengerFeedback.pnr_checked_at < utcnow() - RECHECK_AGAIN_AFTER))
    if journey_id is not None:
        return and_(PassengerFeedback.journey_id == journey_id, or_(PassengerFeedback.repnr_check == 0, kept))
    running = PassengerFeedback.journey_id.in_(select(Journey.id).where(Journey.end_date >= today_ist()))
    return or_(PassengerFeedback.repnr_check == 0, and_(kept, running))


def recheck_pnrs(db: Session, provider: PnrProvider, *, limit: int = 50, journey_id: uuid.UUID | None = None,
                 actor_id: uuid.UUID | None = None) -> dict:
    """The PNR re-check (scheduled: app.cli recheck-pnrs; by hand: recheck_by_hand, for one journey or all): feedback
    saved while PNR fetching was switched off (repnr_check 0) is checked against the ticket once fetching is on again,
    oldest first, and set to 1. Also takes invalid ones an earlier re-check kept (_to_recheck).

    The result is recorded as for a live check: pnr_status valid/invalid, pnr_details (with the reason when invalid)
    and the ticket columns. An invalid PNR voids the feedback, which frees its coach slot for another passenger.
    Except: the railway drops a PNR some days after the trip, so "not found" once the journey has ended proves
    nothing; such a feedback is marked invalid but kept, and a reviewer decides about it.
    A provider outage stops the run and leaves the rest at 0 for the next one."""
    tally = dict(checked=0, valid=0, invalid=0, remaining=0, skipped=False, stopped=None)
    if not system_settings.pnr_fetch_enabled(db):
        tally["skipped"] = True
    else:
        ids = db.scalars(select(PassengerFeedback.id).where(_to_recheck(journey_id))
                         .order_by(PassengerFeedback.server_timestamp).limit(max(limit, 1))).all()
        for fb_id in ids:
            fb = db.scalar(select(PassengerFeedback).where(PassengerFeedback.id == fb_id, _to_recheck(journey_id)).with_for_update())
            if fb is None:  # another run took it meanwhile
                db.rollback()
                continue
            if not fb.pnr:  # nothing to check
                fb.repnr_check = 1
                db.commit()
                continue
            try:
                result = pnr_cache.lookup(db, provider, fb.pnr)
            except ProviderUnavailable as exc:
                db.rollback()
                tally["stopped"] = str(exc)[:200]
                break
            j = db.get(Journey, fb.journey_id)
            match = match_pnr(j, fb, result, get_policy(db, fb.division_id))
            reason = match["reason"]
            fb.pnr_checked_at = utcnow()
            fb.pnr_details = {**_pnr_details(result, match), "reason": reason, "rechecked": True}
            if result.found:
                fb.pnr_journey_date = result.journey_date
                fb.boarding_code = result.boarding_code or result.from_code
                fb.alighting_code = result.alighting_code
                _store_ticket(fb, result)
            if reason:
                fb.pnr_status = PnrStatus.INVALID
                if (result.found or today_ist() <= j.end_date) and fb.status != PassengerFeedbackStatus.VOID:
                    fb.status = PassengerFeedbackStatus.VOID
                    fb.void_reason = reason
                tally["invalid"] += 1
            else:
                fb.pnr_status = PnrStatus.VALID
                fb.train_no = match["train_no"] or fb.train_no
                fb.direction = match["direction"] or fb.direction
                fb.coach_verified = match["coach_verified"]
                if match["berth"] and not fb.seat_no:
                    fb.seat_no = match["berth"][:10]
                tally["valid"] += 1
            fb.repnr_check = 1
            audit(db, actor_id=actor_id, action="feedback.passenger.pnr_recheck", entity=fb, division_id=fb.division_id,
                  changes={"pnr_status": fb.pnr_status, "reason": reason, "checks": match["checks"]})
            db.commit()
            tally["checked"] += 1
    tally["remaining"] = db.scalar(select(func.count()).select_from(PassengerFeedback).where(_to_recheck(journey_id))) or 0
    return tally


def recheck_by_hand(db: Session, p: Principal, provider: PnrProvider, journey_id: uuid.UUID | None) -> dict:
    """The "Check now" button: a few at a time, so a page can show how far it is; it asks again while some remain.
    One journey: whoever collects its feedback or may void it. Every journey: Super Admin."""
    if journey_id is None:
        if not p.is_super_admin:
            raise Forbidden("Only the Super Admin can check every journey")
    else:
        j = get_journey(db, p, journey_id)
        if not p.has("feedback.review", j.division_id):
            p.require("feedback.collect", j.division_id)
            _require_journey_staff(db, p, j)
    if not system_settings.pnr_fetch_enabled(db):
        raise BusinessRuleViolation("PNR fetching is switched off in Master settings. Switch it on to check these PNRs",
                                    code="pnr_fetch_disabled")
    return recheck_pnrs(db, provider, limit=10, journey_id=journey_id, actor_id=p.id)


def recheck_now(provider: PnrProvider) -> None:
    """The re-check in its own session, as a background task: run when PNR fetching is switched on, so the waiting
    feedback does not sit until the next scheduled run (which picks up whatever this leaves)."""
    from app.db import get_sessionmaker, write_intent

    with write_intent(), get_sessionmaker()() as db:
        recheck_pnrs(db, provider, limit=200)


def _record_outage(db: Session, p: Principal, fb: PassengerFeedback, action: str, exc: Exception) -> None:
    """A provider that could not answer leaves the feedback as it was; the outage itself is logged (for the
    verification failure report) in its own transaction. The reason names the failure, never the PNR."""
    fb_id, division_id = fb.id, fb.division_id
    db.rollback()
    db.add(AuditLog(actor_id=p.id, division_id=division_id, action=action, entity_type="passenger_feedback",
                    entity_id=str(fb_id), changes={"reason": str(exc)[:120]}))
    db.commit()


def _norm(code: str | None) -> str:
    return (code or "").replace(" ", "").upper()


def match_pnr(j: Journey, fb: PassengerFeedback, result, policy) -> dict:
    """How a PNR result fits the journey (pure). reason = None when it fits. checks records what was and was
    not checked (a field the provider did not return is "unknown", never assumed)."""
    out = dict(reason=None, train_no=None, direction=None, coach=fb.coach_code, coach_verified=False, berth=None,
               checks={}, ticket_coaches=[])
    checks = out["checks"]
    if not result.found:
        out["reason"] = "PNR not found"
        return out
    if result.train_cancelled:
        out["reason"] = "The train is cancelled on this PNR's date"
        return out
    if result.all_cancelled:
        out["reason"] = "The ticket on this PNR is cancelled"
        return out
    # The train: one that runs on the feedback day (its leg), else any train of the journey (layover days and
    # journeys without legs use the older rule, pnr_train_day_mapping).
    info = feedback_plan.day_info(j, fb.journey_day)
    expected = set(info["train_nos"]) or _expected_train_numbers(j, fb.journey_day, policy.pnr_train_day_mapping)
    if result.train_number not in expected:
        out["reason"] = "PNR is for a different train"
        checks["train"] = "mismatch"
        return out
    checks["train"] = "ok"
    out["train_no"] = result.train_number
    leg = feedback_plan.leg_for(j, result.train_number)
    if leg is not None:
        out["direction"] = leg["direction"]
    # The date: the ticket's journey date is the boarding date, which falls on the leg's run.
    if result.journey_date is None or leg is None:
        checks["date"] = "unknown"
    elif not (leg["departs_on"] <= result.journey_date <= leg["arrives_on"]):
        out["reason"] = "PNR is for another date of this train"
        checks["date"] = "mismatch"
        return out
    elif fb.feedback_date < result.journey_date:
        out["reason"] = "The passenger boards after the feedback date"
        checks["date"] = "mismatch"
        return out
    else:
        checks["date"] = "ok"
    # The stations: boarding before alighting, both on the leg's route (a station on it twice may match either).
    board, alight = result.boarding_code or result.from_code, result.alighting_code
    codes = [s.get("code") for s in (leg or {}).get("stops") or []]
    if not codes or not board or not alight:
        checks["stations"] = "unknown"
    else:
        firsts = [i for i, c in enumerate(codes) if c == board]
        lasts = [i for i, c in enumerate(codes) if c == alight]
        if not firsts or not lasts or min(firsts) >= max(lasts):
            out["reason"] = "PNR stations are not on this train's route"
            checks["stations"] = "mismatch"
            return out
        checks["stations"] = "ok"
    # The coach: the passenger's allocation (current, else booking), live passengers only.
    live = [x for x in result.passengers if not x.cancelled]
    coaches = list(dict.fromkeys(x.coach for x in live if x.coach)) or sorted(result.coach_ids)
    journey_coaches = {_norm(c.code): c.code for c in j.coaches}
    if _norm(fb.coach_code) in {_norm(c) for c in coaches}:
        out["coach_verified"] = True
        checks["coach"] = "ok"
    elif on_journey := [journey_coaches[_norm(c)] for c in coaches if _norm(c) in journey_coaches]:
        # The ticket is for another coach of this train: the feedback belongs there, not in the coach picked.
        # It is refused (never moved), so the collector takes it in the right coach.
        checks["coach"] = "mismatch"
        out["ticket_coaches"] = on_journey
        out["reason"] = f"PNR is for coach {', '.join(on_journey)}, not coach {fb.coach_code}"
        return out
    elif coaches:
        checks["coach"] = "mismatch"
        if policy.pnr_coach_match_required:
            out["reason"] = "PNR coach does not match"
            return out
    else:
        checks["coach"] = "unknown"
        if policy.pnr_coach_match_required:
            out["reason"] = ("The ticket is waitlisted, not confirmed" if result.all_waitlisted
                             else "PNR coach does not match")
            return out
    seat = next((x for x in live if x.coach and _norm(x.coach) == _norm(out["coach"])), None)
    out["berth"] = seat.berth if seat is not None else None
    return out


def ticket_line(result, coach_code: str | None):
    """The ticket's passenger line for this feedback: the one in the feedback's coach, else the first line still
    on the ticket (a PNR carries several passengers but no names)."""
    live = [x for x in result.passengers if not x.cancelled]
    return next((x for x in live if x.coach and _norm(x.coach) == _norm(coach_code or "")), None) or next(iter(live), None)


def _store_ticket(fb: PassengerFeedback, result) -> None:
    """The ticket in its own columns (alongside pnr_details): train name, class, chart, and the passenger line's
    status, coach and berth, e.g. CNF/A1/17/SL."""
    line = ticket_line(result, fb.coach_code)
    fb.pnr_train_name = (result.train_name or "")[:60] or None
    fb.pnr_class = (result.journey_class or "")[:5] or None
    fb.pnr_chart_prepared = result.chart_prepared if result.chart_status else None
    fb.pnr_source = (result.source or "")[:12] or None
    fb.pnr_coach = (line.coach or "")[:10] or None if line else None
    fb.pnr_berth_no = line.berth_no if line else None
    fb.pnr_berth_code = (line.berth_code or "")[:4] or None if line else None
    status = "/".join(str(x) for x in (line.status, line.coach, line.berth_no, line.berth_code) if x) if line else ""
    fb.pnr_booking_status = status[:40] or None


def _pnr_details(result, match: dict) -> dict:
    """What is kept of the provider's answer: train, date, stations, class, chart and each passenger's status,
    coach and berth. The provider returns no passenger names; nothing personal beyond the ticket is stored."""
    return {
        "found": result.found, "source": result.source,
        "train_number": result.train_number, "train_name": result.train_name,
        "coach_ids": sorted(result.coach_ids), "status": result.status_text,
        "journey_date": result.journey_date.isoformat() if result.journey_date else None,
        "boarding": result.boarding_code, "from": result.from_code, "to": result.to_code, "upto": result.upto_code,
        "class": result.journey_class, "chart_status": result.chart_status, "train_cancelled": result.train_cancelled,
        "passengers": [dict(serial=x.serial, status=x.status, coach=x.coach, berth=x.berth) for x in result.passengers],
        "matched_coach": match["coach"] if not match["reason"] else None, "berth": match["berth"],
        "direction": match["direction"], "checks": match["checks"],
    }


def _expected_train_numbers(j: Journey, day: int, day_mapping: bool) -> set[str]:
    def numbers(train) -> set[str]:
        return {n.strip() for n in train.train_no.split("/")} if train else set()

    main, linked = numbers(j.train), numbers(j.linked_train)
    if not day_mapping or not linked:
        return main | linked
    return main if day <= (j.operational_days + 1) // 2 else linked


def _otp_hash(feedback_id: uuid.UUID, code: str) -> str:
    pepper = get_settings().otp_pepper.get_secret_value().encode()
    return hmac.new(pepper, f"{feedback_id}:{code}".encode(), hashlib.sha256).hexdigest()


def send_otp(db: Session, p: Principal, sms: SmsProvider, feedback_id: uuid.UUID, mobile: str | None = None) -> dict:
    """`mobile`: the passenger's number as confirmed by the collector (resend dialog). A different number is
    checked like one given at the start, and replaces the record's only once the code has been issued (sent by
    SMS, or held back in master-OTP mode, where no number gets an SMS); a refused or failed send keeps the old one."""
    settings = get_settings()
    fb = _load_feedback(db, p, feedback_id, for_update=True)
    _require_collector(p, fb)
    if fb.status != PassengerFeedbackStatus.DRAFT or fb.otp_status not in (OtpStatus.NOT_SENT, OtpStatus.SENT):
        raise BusinessRuleViolation("OTP cannot be sent in the current state", code="invalid_state")
    new_mobile = mobile if mobile and mobile != fb.mobile else None
    if new_mobile:
        _reject_staff_mobile(db, new_mobile)
        _duplicate_checks(db, fb.id, fb.journey_id, None, new_mobile, fb.feedback_date, fb.coach_code,
                          fb.journey_day, None)
    if not system_settings.sms_enabled(db):
        # SMS switched off app-wide: nothing is sent, but the OTP step stays. The record waits for a code as if
        # one had been sent, and any 4-8 digit code the collector types is accepted and kept (temp_otp). A number
        # corrected in the resend dialog still replaces the record's: no SMS has to reach it.
        changed = fb.otp_status == OtpStatus.NOT_SENT or bool(new_mobile)
        if new_mobile:
            _change_mobile(db, p, fb, new_mobile)
        if fb.otp_status == OtpStatus.NOT_SENT:
            fb.otp_status = OtpStatus.SENT
            audit(db, actor_id=p.id, action="feedback.passenger.otp_dummy", entity=fb, division_id=fb.division_id,
                  changes={"reason": "sms_disabled"})
        if changed:
            _commit_transition(db)  # also maps a duplicate mobile (unique index) to duplicate_feedback
        return dict(otp_status=fb.otp_status, expires_at=None, resend_available_at=None,
                    sends_remaining=0, mobile_masked=fb.mobile_masked, sms_disabled=True)
    # The mobile number is verified first, then the PNR (either order is accepted: both must pass before the
    # feedback counts, and verification is always decided here, never by what the device reports).
    now = utcnow()
    challenge = db.scalar(select(OtpChallenge).where(OtpChallenge.feedback_id == fb.id))
    if challenge is not None:
        if challenge.send_count >= settings.otp_max_sends:
            raise BusinessRuleViolation("OTP resend limit reached", code="otp_send_limit")
        wait_until = challenge.last_sent_at + timedelta(seconds=settings.otp_resend_cooldown_seconds)
        if now < wait_until:
            raise BusinessRuleViolation("Please wait before requesting another OTP", code="otp_cooldown",
                                        details={"resend_available_at": wait_until.isoformat()})
    code = f"{secrets.randbelow(1_000_000):06d}"
    master_only = settings.feedback_master_otp is not None and not getattr(sms, "enabled", True)
    try:
        if not master_only:
            sms.send_otp(new_mobile or fb.mobile, code)
    except ProviderUnavailable as exc:
        _record_outage(db, p, fb, "feedback.passenger.sms_unavailable", exc)
        raise ServiceUnavailable("SMS service unavailable; try again later", code="sms_unavailable") from exc
    if new_mobile:
        _change_mobile(db, p, fb, new_mobile)
    expires = now + timedelta(seconds=settings.otp_ttl_seconds)
    if challenge is None:
        challenge = OtpChallenge(feedback_id=fb.id, mobile=fb.mobile, code_hash=_otp_hash(fb.id, code), expires_at=expires,
                                 attempts=0, send_count=1, last_sent_at=now)
        db.add(challenge)
    else:
        challenge.mobile = fb.mobile
        challenge.code_hash = _otp_hash(fb.id, code)
        challenge.expires_at = expires
        challenge.attempts = 0
        challenge.send_count += 1
        challenge.last_sent_at = now
    fb.otp_status = OtpStatus.SENT
    audit(db, actor_id=p.id, action="feedback.passenger.otp_sent", entity=fb, division_id=fb.division_id,
          changes={"send_count": challenge.send_count, "sms_skipped_master_otp": master_only})
    db.commit()
    return dict(otp_status=fb.otp_status, expires_at=expires,
                resend_available_at=now + timedelta(seconds=settings.otp_resend_cooldown_seconds),
                sends_remaining=settings.otp_max_sends - challenge.send_count, mobile_masked=fb.mobile_masked)


def verify_otp(db: Session, p: Principal, feedback_id: uuid.UUID, body: OtpVerify) -> PassengerFeedback:
    settings = get_settings()
    fb = _load_feedback(db, p, feedback_id, for_update=True)
    _require_collector(p, fb)
    if fb.otp_status != OtpStatus.SENT or fb.status != PassengerFeedbackStatus.DRAFT:
        raise BusinessRuleViolation("No OTP is awaiting verification", code="invalid_state")
    if not system_settings.sms_enabled(db):
        return _accept_dummy_otp(db, p, fb, body.code)
    challenge = db.scalar(select(OtpChallenge).where(OtpChallenge.feedback_id == fb.id).with_for_update())
    if challenge is None:  # waited for a dummy code while SMS was off; SMS is on again
        raise BusinessRuleViolation("SMS is on again: request a new OTP", code="otp_expired")
    if utcnow() > challenge.expires_at:
        raise BusinessRuleViolation("OTP expired; request a new one", code="otp_expired")
    challenge.attempts += 1
    master = settings.feedback_master_otp
    via_master = master is not None and hmac.compare_digest(master.get_secret_value(), body.code)
    if not via_master and not hmac.compare_digest(challenge.code_hash, _otp_hash(fb.id, body.code)):
        if challenge.attempts >= settings.otp_max_attempts:
            fb.otp_status = OtpStatus.LOCKED
            fb.status = PassengerFeedbackStatus.VOID
            fb.void_reason = "Too many incorrect OTP attempts"
        audit(db, actor_id=p.id, action="feedback.passenger.otp_failed", entity=fb, division_id=fb.division_id,
              changes={"attempts": challenge.attempts})
        db.commit()
        if fb.otp_status == OtpStatus.LOCKED:
            raise BusinessRuleViolation("Too many incorrect attempts; feedback voided", code="otp_locked")
        raise BusinessRuleViolation("Incorrect OTP", code="otp_invalid",
                                    details={"attempts_remaining": settings.otp_max_attempts - challenge.attempts})
    challenge.verified_at = utcnow()
    fb.otp_status = OtpStatus.VERIFIED
    _maybe_verified(fb)
    audit(db, actor_id=p.id, action="feedback.passenger.otp_verified", entity=fb, division_id=fb.division_id,
          changes={"via": "master_otp" if via_master else "sms"})
    _commit_transition(db)
    return fb


def _accept_dummy_otp(db: Session, p: Principal, fb: PassengerFeedback, code: str) -> PassengerFeedback:
    """SMS switched off app-wide: whatever code the collector typed is accepted, never checked, and kept on the
    record (temp_otp) so it shows how the feedback got through."""
    fb.temp_otp = code
    fb.otp_status = OtpStatus.VERIFIED
    _maybe_verified(fb)
    audit(db, actor_id=p.id, action="feedback.passenger.otp_verified", entity=fb, division_id=fb.division_id,
          changes={"via": "dummy_otp_sms_disabled"})
    _commit_transition(db)
    return fb


def complete_passenger(db: Session, p: Principal, feedback_id: uuid.UUID, body: PassengerFeedbackComplete) -> PassengerFeedback:
    journey_id = db.scalar(select(PassengerFeedback.journey_id).where(PassengerFeedback.id == feedback_id))
    if journey_id is not None:
        _lock_journey(db, journey_id)
    fb = _load_feedback(db, p, feedback_id, for_update=True)
    _require_collector(p, fb)
    if fb.status == PassengerFeedbackStatus.COMPLETED:
        if sorted(map(_answer_key, fb.ratings)) == sorted(map(_answer_key, body.ratings)):
            return fb  # idempotent replay
        raise Conflict("Feedback already completed", code="already_completed")
    if fb.status == PassengerFeedbackStatus.VOID:  # e.g. its PNR was found invalid while the questions were open
        raise BusinessRuleViolation(f"This feedback cannot be counted: {fb.void_reason or 'it was voided'}", code="feedback_void")
    bank = db.get(QuestionBank, fb.bank_id)
    pnr_ok = _pnr_ok(fb)
    awaiting_otp =fb.status == PassengerFeedbackStatus.DRAFT and fb.otp_status == OtpStatus.SENT and pnr_ok
    if body.agree_without_otp:
        # "Agree without OTP": the division lets the collector take the passenger's word instead of the SMS
        # code. Whatever was typed is kept as temp_otp, never checked; the record shows how it got through.
        if not get_policy(db, fb.division_id).passenger_otp_agree_allowed:
            raise Forbidden("This division does not allow feedback without the OTP", code="otp_agree_not_allowed")
        if not (fb.status == PassengerFeedbackStatus.DRAFT and pnr_ok
                and fb.otp_status in (OtpStatus.NOT_SENT, OtpStatus.SENT)):
            raise BusinessRuleViolation("No OTP is awaiting verification", code="invalid_state")
        if not body.otp:
            raise BusinessRuleViolation("Enter a code to agree without the OTP", code="otp_required")
        _validate_ratings(bank, fb.coach_class, body.ratings)
        fb.temp_otp = body.otp
        fb.otp_status = OtpStatus.VERIFIED
        _maybe_verified(fb)
        audit(db, actor_id=p.id, action="feedback.passenger.otp_verified", entity=fb, division_id=fb.division_id,
              changes={"via": "agree_without_otp"})
        awaiting_otp = False
    if awaiting_otp:
        # The questions are answered while the OTP is on its way; the code is entered with the answers and
        # checked here, before they are stored. A wrong code changes nothing but the attempt count.
        if not body.otp:
            raise BusinessRuleViolation("Enter the OTP sent to the passenger", code="otp_required")
        if not system_settings.sms_enabled(db):
            # SMS off: any 4-8 digit code is a dummy OTP, accepted and kept.
            _validate_ratings(bank, fb.coach_class, body.ratings)
            _accept_dummy_otp(db, p, fb, body.otp)
        else:
            if len(body.otp) != 6:
                raise BusinessRuleViolation("The OTP is 6 digits", code="otp_invalid")
            _validate_ratings(bank, fb.coach_class, body.ratings)
            verify_otp(db, p, feedback_id, OtpVerify(code=body.otp))
        _lock_journey(db, fb.journey_id)  # the OTP step committed, releasing the locks
        fb = _load_feedback(db, p, feedback_id, for_update=True)
    if fb.status != PassengerFeedbackStatus.VERIFIED:
        raise BusinessRuleViolation("Feedback must be verified before ratings are submitted", code="not_verified",
                                    details={"pnr_status": fb.pnr_status, "otp_status": fb.otp_status})
    _validate_ratings(bank, fb.coach_class, body.ratings)
    if fb.round_no is None:
        # Checked again here: another collector may have filled the coach while these questions were open.
        _check_coach_full(db, db.get(Journey, fb.journey_id), fb.id, fb.coach_code, fb.direction, fb.journey_day)
    fb.voice_media_id = media.claim(db, body.voice_media_id, MediaKind.FEEDBACK_VOICE, fb.division_id, p.id,
                                    required=False, label="Voice recording")
    fb.ratings = _answer_rows(PassengerFeedbackRating, body.ratings)
    fb.comments = body.comments
    fb.status = PassengerFeedbackStatus.COMPLETED
    fb.completed_at = utcnow()
    audit(db, actor_id=p.id, action="feedback.passenger.complete", entity=fb, division_id=fb.division_id)
    _commit_transition(db)
    return fb


def void_passenger(db: Session, p: Principal, feedback_id: uuid.UUID, body: VoidIn) -> PassengerFeedback:
    fb = _load_feedback(db, p, feedback_id, for_update=True)
    if fb.status == PassengerFeedbackStatus.VOID:
        return fb
    # The collector may always discard their own unfinished feedback (left before it was submitted).
    own_unfinished = fb.collected_by_id == p.id and fb.status in UNFINISHED
    if not own_unfinished:
        p.require("feedback.review", fb.division_id)
    audit(db, actor_id=p.id, action="feedback.passenger.void", entity=fb, division_id=fb.division_id,
          changes={"from": fb.status, "reason": body.reason})
    fb.status = PassengerFeedbackStatus.VOID
    fb.void_reason = body.reason
    db.commit()
    return fb


def get_passenger(db: Session, p: Principal, feedback_id: uuid.UUID) -> PassengerFeedback:
    fb = _load_feedback(db, p, feedback_id)
    # Not a column: whether the collector may offer "Agree without OTP" on this record (its division's policy).
    fb.otp_agree_allowed = get_policy(db, fb.division_id).passenger_otp_agree_allowed
    fb.sms_disabled = not system_settings.sms_enabled(db)
    return fb


def list_passenger(db: Session, p: Principal, params: PageParams, *, journey_id, status, coach_code, journey_day, division_id=None):
    divisions = p.require_any_division("feedback.read")
    full = [d for d in divisions if p.has("journeys.read_all", d)]
    stmt = (select(PassengerFeedback).options(selectinload(PassengerFeedback.ratings))
            .join(Journey, Journey.id == PassengerFeedback.journey_id)
            .where(PassengerFeedback.division_id.in_(divisions),
                   or_(PassengerFeedback.division_id.in_(full), PassengerFeedback.collected_by_id == p.id,
                       Journey.supervisor_id == p.id)))
    for col, val in ((PassengerFeedback.journey_id, journey_id), (PassengerFeedback.status, status),
                     (PassengerFeedback.coach_code, coach_code), (PassengerFeedback.journey_day, journey_day),
                     (PassengerFeedback.division_id, division_id)):
        if val is not None:
            stmt = stmt.where(col == val)
    return paginate(db, stmt.order_by(PassengerFeedback.server_timestamp.desc(), PassengerFeedback.id), params)


# ---- railway workflow --------------------------------------------------------------------------------------


def _check_railway_limit(db: Session, j: Journey, day: int, policy) -> None:
    """Train Master's number is per direction: that many on the up train and as many again on the down train.
    A day both trains run counts towards either, so only the journey's total limits it. A train without a
    number keeps the division's limit per journey."""
    by_day = dict(db.execute(select(RailwayFeedback.journey_day, func.count()).where(
        RailwayFeedback.journey_id == j.id, RailwayFeedback.verification_status != "rejected")
        .group_by(RailwayFeedback.journey_day)).all())
    target = j.train.railway_feedback_target
    limit = target * (2 if j.linked_train_id else 1) if target else policy.railway_feedback_limit_per_journey
    if sum(by_day.values()) >= limit:
        raise Conflict(f"Railway feedback limit ({limit}) reached for this journey", code="railway_feedback_limit")
    if not target:
        return
    direction = feedback_plan.day_info(j, day)["direction"]
    if direction in (feedback_plan.OUTBOUND, feedback_plan.RETURN) and sum(
            n for d, n in by_day.items() if feedback_plan.day_info(j, d)["direction"] == direction) >= target:
        name = direction_name(j.train, direction).lower()
        raise Conflict(f"The {name} train already has its {target} railway feedback{'s' if target > 1 else ''}",
                       code="railway_feedback_limit")


def create_railway(db: Session, p: Principal, body: RailwayFeedbackIn, *, commit: bool = True) -> tuple[RailwayFeedback, bool]:
    digest = payload_hash(body)
    if (existing := check_replay(db, RailwayFeedback, body.id, digest, "created_by_id", p.id)) is not None:
        return existing, True
    j = get_journey(db, p, body.journey_id, for_update=True)  # lock serialises the per-journey limit check
    p.require("feedback.railway.submit", j.division_id)
    _require_journey_staff(db, p, j)
    policy = get_policy(db, j.division_id)
    captured_on = check_capture_window(j, body.device_timestamp, policy.attendance_late_grace_days)
    if body.journey_day > j.operational_days or not day_is_open(j, body.journey_day, captured_on):
        raise BusinessRuleViolation("Feedback is not open for this journey day", code="day_not_open")
    coach_class = _coach(j, body.coach_code).classification if body.coach_code else None
    _check_railway_limit(db, j, body.journey_day, policy)
    bank = journey_bank(db, j, "railway")
    _validate_ratings(bank, coach_class, body.ratings)
    fb = RailwayFeedback(**body.model_dump(exclude={"ratings"}), division_id=j.division_id, bank_id=bank.id,
                         created_by_id=p.id, payload_hash=digest,
                         # Approved on arrival: nobody verifies or rejects railway feedback.
                         verification_status="verified", verified_at=utcnow(),
                         ratings=_answer_rows(RailwayFeedbackRating, body.ratings))
    db.add(fb)
    db.flush()
    audit(db, actor_id=p.id, action="feedback.railway.create", entity=fb, division_id=j.division_id,
          changes={"railway_employee_id": body.railway_employee_id, "day": body.journey_day})
    if commit:
        db.commit()
    return fb, False


def review_railway(db: Session, p: Principal, feedback_id: uuid.UUID, body: ReviewIn) -> RailwayFeedback:
    fb = get_or_404(db, RailwayFeedback, feedback_id, "Feedback")
    p.require("feedback.review", fb.division_id)
    # Rejecting is how a railway feedback is voided (taken by mistake): it is not counted any more and its place
    # opens again. Whoever may do that may do it to their own, as with passenger feedback.
    if fb.created_by_id == p.id and body.status != VerificationStatus.REJECTED:
        raise Forbidden("You cannot review feedback you recorded", code="self_review")
    audit(db, actor_id=p.id, action="feedback.railway.review", entity=fb, division_id=fb.division_id,
          changes={"status": {"from": fb.verification_status, "to": body.status.value}, "remarks": body.remarks})
    fb.verification_status = body.status.value
    fb.verified_by_id = p.id
    fb.verified_at = utcnow()
    db.commit()
    return fb


def list_railway(db: Session, p: Principal, params: PageParams, *, journey_id, division_id=None):
    divisions = p.require_any_division("feedback.read")
    full = [d for d in divisions if p.has("journeys.read_all", d)]
    stmt = (select(RailwayFeedback).options(selectinload(RailwayFeedback.ratings))
            .join(Journey, Journey.id == RailwayFeedback.journey_id)
            .where(RailwayFeedback.division_id.in_(divisions),
                   or_(RailwayFeedback.division_id.in_(full), RailwayFeedback.created_by_id == p.id, Journey.supervisor_id == p.id)))
    if journey_id:
        stmt = stmt.where(RailwayFeedback.journey_id == journey_id)
    if division_id:
        stmt = stmt.where(RailwayFeedback.division_id == division_id)
    return paginate(db, stmt.order_by(RailwayFeedback.server_timestamp.desc(), RailwayFeedback.id), params)

