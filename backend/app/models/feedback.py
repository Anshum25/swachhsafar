import uuid
from datetime import date, datetime
from enum import StrEnum

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    Numeric,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
    false,
    func,
    text,
)
from sqlalchemy.orm import Mapped, deferred, mapped_column, relationship

from app.models.base import Base, GeoPoint, Timestamps, UUIDPk, str_enum, TZDateTime
from app.models.org import JSONType
from app.models.trains import CoachClass


_STATION_BANK = "is_active AND division_id IS NOT NULL AND train_id IS NULL"
_DEFAULT_BANK = "is_active AND division_id IS NULL AND train_id IS NULL"
_TRAIN_BANK = "is_active AND train_id IS NOT NULL"


class FeedbackForm(UUIDPk, Timestamps, Base):
    """One page of a railway paper feedback form (ANNEXURE-S4 AC, TS-13 Non-AC, TS-12 Vande Bharat...), kept as the
    PDF page itself so a printed feedback is the official page, unchanged, with the answers stamped on it.
    layout (PDF points from the page's top-left) says where: columns [{label, marks, x}] best first as on the page,
    rows [{y}] one per rated item in order, fields [{key, x, y, w, size, align, bold}], blanks [{x, y, w, h}]
    (white boxes over sample text) and tick_size. Super Admin keeps them in Masters > Feedback forms (migration 0068)."""

    __tablename__ = "feedback_forms"

    code: Mapped[str] = mapped_column(String(40), nullable=False, unique=True)
    name: Mapped[str] = mapped_column(String(150), nullable=False)
    page_pdf: Mapped[bytes] = deferred(mapped_column(LargeBinary, nullable=False))
    width: Mapped[float] = mapped_column(Numeric(8, 2), nullable=False)
    height: Mapped[float] = mapped_column(Numeric(8, 2), nullable=False)
    layout: Mapped[dict] = mapped_column(JSONType, nullable=False)


class QuestionBank(UUIDPk, Timestamps, Base):
    """A versioned set of rating questions. division_id NULL = default bank for divisions without their own.
    train_id set = one train's own bank (Train Master, migration 0067): never a station's or the default bank;
    division_id is then the train's division."""

    __tablename__ = "question_banks"
    __table_args__ = (
        CheckConstraint("scale_min < scale_max", name="scale_order"),
        Index("uq_question_banks_active_division", "division_id", "audience", unique=True,
              postgresql_where=text(_STATION_BANK), sqlite_where=text(_STATION_BANK)),
        Index("uq_question_banks_active_default", "audience", unique=True,
              postgresql_where=text(_DEFAULT_BANK), sqlite_where=text(_DEFAULT_BANK)),
        Index("uq_question_banks_active_train", "train_id", "audience", unique=True,
              postgresql_where=text(_TRAIN_BANK), sqlite_where=text(_TRAIN_BANK)),
    )

    division_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("divisions.id"))
    train_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("trains.id", name="fk_question_banks_train_id_trains"),
                                                       index=True)
    audience: Mapped[str] = mapped_column(String(10), nullable=False)  # passenger | railway
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    scale_min: Mapped[int] = mapped_column(Integer, nullable=False)
    scale_max: Mapped[int] = mapped_column(Integer, nullable=False)
    # Answer choices shown as faces, worst first (e.g. Poor … Excellent). Choice k is stored as rating
    # scale_min + k, so scores and PSI keep working. NULL = plain numbered scale (older banks).
    option_labels: Mapped[list[str] | None] = mapped_column(JSONType)
    # What each face is worth in reports, 0-1, one per option_labels entry (e.g. Poor 0.2 ... Excellent 1).
    # NULL = evenly spaced from 0 (worst) to 1 (best), as before (migration 0036; reports.rating_value).
    option_scores: Mapped[list[float] | None] = mapped_column(JSONType)
    # An emoji shown for each face instead of the drawn one, one per option_labels entry; "" = the drawn face.
    # NULL = drawn faces only (migration 0071).
    option_emojis: Mapped[list[str] | None] = mapped_column(JSONType)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # The railway's paper forms this bank's feedback is printed on (Reports > Feedback forms, migration 0068):
    # one for AC coaches, one for the others. NULL = the drawn form.
    form_ac_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("feedback_forms.id", name="fk_question_banks_form_ac_id"))
    form_non_ac_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("feedback_forms.id", name="fk_question_banks_form_non_ac_id"))

    questions: Mapped[list["Question"]] = relationship(
        back_populates="bank", cascade="all, delete-orphan", order_by="Question.position"
    )


class Question(UUIDPk, Base):
    __tablename__ = "questions"
    __table_args__ = (
        UniqueConstraint("bank_id", "position"),
        CheckConstraint("applies_ac OR applies_non_ac OR applies_gen", name="applies_somewhere"),
    )

    bank_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("question_banks.id", ondelete="CASCADE"), nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    text_en: Mapped[str] = mapped_column(Text, nullable=False)
    text_hi: Mapped[str | None] = mapped_column(Text)
    applies_ac: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    applies_non_ac: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    applies_gen: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)  # General coaches
    required: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # Weight used by the PSI calculation. NULL on every question of a bank = PSI not configured.
    psi_weight: Mapped[float | None] = mapped_column(Numeric(6, 3, asdecimal=False))
    # How it is answered (migration 0034), as on a Google Form: rating (the bank's emoji scale, counts towards
    # PSI), choice (one of `options`, radio), checkbox (any of `options`) or text.
    answer_type: Mapped[str] = mapped_column(String(10), nullable=False, default="rating", server_default="rating")
    options: Mapped[list[str] | None] = mapped_column(JSONType)  # choice / checkbox only
    # Rating only (migration 0069): answered with the bank's "Not attended" face, a remarks box opens under the
    # question (optional). The remark is kept on the answer (the ratings table's answer_text).
    remarks_on_not_attended: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    # Rating only (migration 0070): the answers (values on the bank's scale, e.g. [1] = Poor) that open the remarks
    # box, whatever their labels. NULL / empty = none besides Not attended above.
    remarks_on_values: Mapped[list[int] | None] = mapped_column(JSONType)

    bank: Mapped[QuestionBank] = relationship(back_populates="questions")


class PassengerFeedbackStatus(StrEnum):
    DRAFT = "draft"              # captured, external verification outstanding
    VERIFIED = "verified"        # PNR (if required) and OTP (if required) passed
    COMPLETED = "completed"      # ratings submitted
    VOID = "void"                # cancelled / failed


class PnrStatus(StrEnum):
    NOT_REQUIRED = "not_required"
    PENDING = "pending"
    VALID = "valid"
    INVALID = "invalid"


class OtpStatus(StrEnum):
    NOT_REQUIRED = "not_required"
    NOT_SENT = "not_sent"
    SENT = "sent"
    VERIFIED = "verified"
    LOCKED = "locked"


COUNTED_STATUSES = "status IN ('verified','completed')"


class PassengerFeedback(GeoPoint, Timestamps, Base):
    __tablename__ = "passenger_feedback"
    __table_args__ = (
        Index("uq_passenger_feedback_pnr", "journey_id", "pnr", unique=True, postgresql_where=text(COUNTED_STATUSES), sqlite_where=text(COUNTED_STATUSES)),
        Index("uq_passenger_feedback_mobile_day", "journey_id", "mobile", "feedback_date", unique=True,
              postgresql_where=text(COUNTED_STATUSES), sqlite_where=text(COUNTED_STATUSES)),
        CheckConstraint("pnr IS NULL OR pnr ~ '^[0-9]{10}$'", name="pnr_format"),
        CheckConstraint("mobile ~ '^[6-9][0-9]{9}$'", name="mobile_format"),
        CheckConstraint("journey_day >= 1", name="day_positive"),
        CheckConstraint("repnr_check IN (0, 1)", name="repnr_check_values"),
        Index("ix_passenger_feedback_repnr_pending", "repnr_check",
              postgresql_where=text("repnr_check = 0"), sqlite_where=text("repnr_check = 0")),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    division_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("divisions.id"), nullable=False, index=True)
    journey_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("journeys.id"), nullable=False, index=True)
    bank_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("question_banks.id"), nullable=False)
    coach_code: Mapped[str] = mapped_column(String(10), nullable=False)
    coach_class: Mapped[CoachClass] = mapped_column(str_enum(CoachClass, 8), nullable=False)
    journey_day: Mapped[int] = mapped_column(Integer, nullable=False)
    # The Train Master round the feedback was taken in (migration 0042). None: taken without a round.
    round_no: Mapped[int | None] = mapped_column(Integer)
    feedback_date: Mapped[date] = mapped_column(Date, nullable=False)
    passenger_name: Mapped[str] = mapped_column(String(100), nullable=False)
    mobile: Mapped[str] = mapped_column(String(10), nullable=False)
    pnr: Mapped[str | None] = mapped_column(String(10))
    seat_no: Mapped[str | None] = mapped_column(String(10))
    # General coaches only (migration 0049): the passenger's unreserved ticket number, kept as typed, unchecked.
    ticket_no: Mapped[str | None] = mapped_column(String(20))
    comments: Mapped[str | None] = mapped_column(Text)
    voice_media_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("media_objects.id"), unique=True)
    status: Mapped[PassengerFeedbackStatus] = mapped_column(
        str_enum(PassengerFeedbackStatus, 10), nullable=False, default=PassengerFeedbackStatus.DRAFT, index=True
    )
    pnr_status: Mapped[PnrStatus] = mapped_column(str_enum(PnrStatus, 14), nullable=False)
    pnr_details: Mapped[dict | None] = mapped_column(JSONType)
    pnr_checked_at: Mapped[datetime | None] = mapped_column(TZDateTime())
    otp_status: Mapped[OtpStatus] = mapped_column(str_enum(OtpStatus, 14), nullable=False)
    void_reason: Mapped[str | None] = mapped_column(String(200))
    device_timestamp: Mapped[datetime] = mapped_column(TZDateTime(), nullable=False)
    server_timestamp: Mapped[datetime] = mapped_column(TZDateTime(), server_default=func.now(), nullable=False)
    verified_at: Mapped[datetime | None] = mapped_column(TZDateTime())
    completed_at: Mapped[datetime | None] = mapped_column(TZDateTime())
    collected_by_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), nullable=False)
    payload_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    # ---- where the passenger travels (migration 0022) ----
    # The leg of the journey the feedback day falls on: 1 outbound, 2 return, 3 both, None layover/unknown.
    direction: Mapped[int | None] = mapped_column(Integer)
    # The passenger's train: from the verified PNR, else the one train running that day (None if unknown).
    train_no: Mapped[str | None] = mapped_column(String(15))
    # "selected" (the coach card staff picked) or "pnr" (corrected to the coach on the passenger's ticket).
    coach_source: Mapped[str | None] = mapped_column(String(10))
    # True only when the PNR provider named this coach; False when it could not be checked against a ticket.
    coach_verified: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="0")
    pnr_journey_date: Mapped[date | None] = mapped_column(Date)      # boarding date on the ticket
    boarding_code: Mapped[str | None] = mapped_column(String(8))     # boarding station on the ticket
    alighting_code: Mapped[str | None] = mapped_column(String(8))    # reserved up to
    # The ticket as the PNR check found it, one field per column (pnr_details keeps the provider's whole answer).
    # The passenger line is the one in the coach the feedback is on. Set by verify_pnr, NULL until then.
    pnr_train_name: Mapped[str | None] = mapped_column(String(60))
    pnr_class: Mapped[str | None] = mapped_column(String(5))            # 2A, SL, CC ...
    pnr_booking_status: Mapped[str | None] = mapped_column(String(40))  # e.g. CNF/A1/17/SL
    pnr_coach: Mapped[str | None] = mapped_column(String(10))
    pnr_berth_no: Mapped[int | None] = mapped_column(Integer)
    pnr_berth_code: Mapped[str | None] = mapped_column(String(4))       # LB, MB, UB, SL, SU ...
    pnr_chart_prepared: Mapped[bool | None] = mapped_column(Boolean)
    pnr_source: Mapped[str | None] = mapped_column(String(12))          # railradar / rapidapi
    # "Agree without OTP" (division policy passenger_otp_agree_allowed, migration 0047): the code the collector
    # typed when the passenger agreed without the SMS code. Never checked; NULL when the OTP was verified or
    # not asked.
    temp_otp: Mapped[str | None] = mapped_column(String(8))
    # PNR re-check (migration 0050): 0 = saved while PNR fetching was switched off, waiting for the scheduled
    # re-check (app.cli recheck-pnrs); 1 = re-checked. NULL = no re-check needed (checked live, or no PNR).
    # A re-check only records what the ticket says (pnr_status, pnr_details); it never voids the feedback.
    repnr_check: Mapped[int | None] = mapped_column(SmallInteger)

    ratings: Mapped[list["PassengerFeedbackRating"]] = relationship(cascade="all, delete-orphan")

    @property
    def mobile_masked(self) -> str:
        return f"{self.mobile[:2]}XXXXXX{self.mobile[-2:]}"


class PassengerFeedbackRating(Base):
    __tablename__ = "passenger_feedback_ratings"

    feedback_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("passenger_feedback.id", ondelete="CASCADE"), primary_key=True)
    question_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("questions.id"), primary_key=True)
    # rating: the scale value; choice: the 1-based option picked. NULL for checkbox and text answers.
    value: Mapped[int | None] = mapped_column(Integer)
    choices: Mapped[list[int] | None] = mapped_column(JSONType)  # checkbox: the 1-based options ticked
    answer_text: Mapped[str | None] = mapped_column(Text)        # text answer


class OtpChallenge(UUIDPk, Timestamps, Base):
    """Only an HMAC of the code is stored. One challenge per feedback; resends rotate the code."""

    __tablename__ = "otp_challenges"

    feedback_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("passenger_feedback.id", ondelete="CASCADE"), unique=True, nullable=False)
    mobile: Mapped[str] = mapped_column(String(10), nullable=False)
    code_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(TZDateTime(), nullable=False)
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    send_count: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    last_sent_at: Mapped[datetime] = mapped_column(TZDateTime(), nullable=False)
    verified_at: Mapped[datetime | None] = mapped_column(TZDateTime())


class RailwayFeedback(GeoPoint, Timestamps, Base):
    __tablename__ = "railway_feedback"
    __table_args__ = (CheckConstraint("journey_day >= 1", name="day_positive"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    division_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("divisions.id"), nullable=False, index=True)
    journey_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("journeys.id"), nullable=False, index=True)
    bank_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("question_banks.id"), nullable=False)
    railway_employee_id: Mapped[str] = mapped_column(String(32), nullable=False)
    official_name: Mapped[str] = mapped_column(String(100), nullable=False)
    designation: Mapped[str | None] = mapped_column(String(100))
    coach_code: Mapped[str | None] = mapped_column(String(10))
    journey_day: Mapped[int] = mapped_column(Integer, nullable=False)
    comments: Mapped[str | None] = mapped_column(Text)
    verification_status: Mapped[str] = mapped_column(String(10), nullable=False, default="submitted")
    verified_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    verified_at: Mapped[datetime | None] = mapped_column(TZDateTime())
    device_timestamp: Mapped[datetime] = mapped_column(TZDateTime(), nullable=False)
    server_timestamp: Mapped[datetime] = mapped_column(TZDateTime(), server_default=func.now(), nullable=False)
    created_by_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), nullable=False)
    payload_hash: Mapped[str] = mapped_column(String(64), nullable=False)

    ratings: Mapped[list["RailwayFeedbackRating"]] = relationship(cascade="all, delete-orphan")


class RailwayFeedbackRating(Base):
    __tablename__ = "railway_feedback_ratings"

    feedback_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("railway_feedback.id", ondelete="CASCADE"), primary_key=True)
    question_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("questions.id"), primary_key=True)
    # rating: the scale value; choice: the 1-based option picked. NULL for checkbox and text answers.
    value: Mapped[int | None] = mapped_column(Integer)
    choices: Mapped[list[int] | None] = mapped_column(JSONType)  # checkbox: the 1-based options ticked
    answer_text: Mapped[str | None] = mapped_column(Text)        # text answer


class PnrLookup(Base):
    """The last answer a PNR provider gave for a PNR, kept until `expires_at` so the same PNR is not fetched
    again (app/services/pnr_cache.py). `result` is the parsed PnrResult (external.pnr_result_to_dict): train,
    date, stations, class, chart and each passenger's status, coach and berth -- no passenger names, and never
    the provider's raw body. Outages are never stored."""

    __tablename__ = "pnr_lookups"

    pnr: Mapped[str] = mapped_column(String(10), primary_key=True)
    found: Mapped[bool] = mapped_column(Boolean, nullable=False)
    source: Mapped[str | None] = mapped_column(String(20))            # railradar | rapidapi
    result: Mapped[dict] = mapped_column(JSONType, nullable=False)
    fetched_at: Mapped[datetime] = mapped_column(TZDateTime(), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(TZDateTime(), nullable=False, index=True)
    hits: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
