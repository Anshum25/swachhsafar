import uuid
from datetime import date, datetime
from typing import Literal

from pydantic import AliasChoices, Field, field_validator, model_validator

from app.models import CoachClass, OtpStatus, PassengerFeedbackStatus, PnrStatus
from app.schemas.common import Captured, CoachCode, Mobile, ReadModel, StrictModel

Audience = Literal["passenger", "railway"]
# How a question is answered, as on a Google Form. Only "rating" (the bank's emoji scale) counts towards PSI.
AnswerType = Literal["rating", "choice", "checkbox", "text"]
CHOICE_TYPES = ("choice", "checkbox")


class QuestionIn(StrictModel):
    # Editing a bank: the question being changed (kept, with its answers); omitted = a new question.
    id: uuid.UUID | None = None
    text_en: str = Field(min_length=3, max_length=500)
    text_hi: str | None = Field(default=None, max_length=500)
    applies_ac: bool = True
    applies_non_ac: bool = True
    applies_gen: bool = True
    required: bool = True
    psi_weight: float | None = Field(default=None, gt=0, le=100)
    answer_type: AnswerType = "rating"
    options: list[str] | None = Field(default=None, max_length=10, description="Choices of a choice/checkbox question")
    remarks_on_not_attended: bool = Field(default=False, description="Rating: open a remarks box when answered Not attended")
    remarks_on_values: list[int] | None = Field(default=None, max_length=10,
                                                description="Rating: the answers (scale values) that open a remarks box")

    @model_validator(mode="after")
    def _applies(self):
        if not (self.applies_ac or self.applies_non_ac or self.applies_gen):
            raise ValueError("question must apply to AC, Non-AC or General coaches")
        if self.answer_type in CHOICE_TYPES:
            opts = [x.strip() for x in self.options or []]
            if not 2 <= len(opts) <= 10:
                raise ValueError("a choice or checkbox question needs 2-10 options")
            if any(not 1 <= len(x) <= 100 for x in opts):
                raise ValueError("each option must be 1-100 characters")
            if len({x.lower() for x in opts}) != len(opts):
                raise ValueError("options of a question must be different")
            self.options = opts
        else:
            self.options = None
        if self.answer_type != "rating":
            self.psi_weight = None  # only ratings count towards PSI
            self.remarks_on_not_attended = False
            self.remarks_on_values = None
        return self


class QuestionBankCreate(StrictModel):
    division_id: uuid.UUID | None = Field(default=None, description="NULL = default bank (Super Admin only)")
    audience: Audience
    name: str = Field(min_length=3, max_length=100)
    scale_min: int | None = Field(default=None, ge=0, le=10)
    scale_max: int | None = Field(default=None, ge=1, le=10)
    option_labels: list[str] | None = Field(default=None, min_length=2, max_length=10,
                                            description="Answer choices, worst first; replaces the numbered scale")
    option_scores: list[float] | None = Field(default=None, min_length=2, max_length=10,
                                              description="Each answer choice's score in reports, 0-1; default evenly spaced")
    option_emojis: list[str] | None = Field(default=None, min_length=2, max_length=10,
                                            description="An emoji per answer choice, shown instead of the drawn face; '' = drawn face")
    questions: list[QuestionIn] = Field(min_length=1, max_length=20)
    form_ac_id: uuid.UUID | None = Field(default=None, description="Paper form for AC coaches (Masters > Feedback forms)")
    form_non_ac_id: uuid.UUID | None = Field(default=None, description="Paper form for Non-AC and General coaches")

    @model_validator(mode="after")
    def _scale(self):
        if self.option_labels is not None:
            labels = [x.strip() for x in self.option_labels]
            if any(not 1 <= len(x) <= 100 for x in labels):
                raise ValueError("each answer option must be 1-100 characters")
            if len({x.lower() for x in labels}) != len(labels):
                raise ValueError("answer options must be different")
            self.option_labels = labels
            self.scale_min, self.scale_max = 1, len(labels)
        elif self.option_scores is not None:
            raise ValueError("option_scores need option_labels")
        if self.option_scores is not None:
            if len(self.option_scores) != len(self.option_labels):
                raise ValueError("give one score per answer option")
            if any(not 0 <= s <= 1 for s in self.option_scores):
                raise ValueError("each score must be from 0 to 1")
            self.option_scores = [round(float(s), 3) for s in self.option_scores]
        if self.option_emojis is not None:
            if self.option_labels is None:
                raise ValueError("option_emojis need option_labels")
            if len(self.option_emojis) != len(self.option_labels):
                raise ValueError("give one emoji (or none) per answer option")
            emojis = [x.strip() for x in self.option_emojis]
            if any(len(x) > 16 for x in emojis):
                raise ValueError("each emoji must be at most 16 characters")
            self.option_emojis = emojis if any(emojis) else None
        if self.option_labels is not None:
            return self
        if self.scale_min is None or self.scale_max is None:
            raise ValueError("give answer options, or scale_min and scale_max")
        if self.scale_min >= self.scale_max:
            raise ValueError("scale_min must be less than scale_max")
        return self

    @model_validator(mode="after")
    def _remarks_on(self):
        # Answers that open the remarks box: only values on this bank's scale, each once, in order.
        for q in self.questions:
            if q.remarks_on_values is not None:
                vals = sorted({v for v in q.remarks_on_values if self.scale_min <= v <= self.scale_max})
                q.remarks_on_values = vals or None
        return self


class BankAssignIn(StrictModel):
    division_ids: list[uuid.UUID] = Field(default_factory=list, max_length=200, description="Stations that should use this bank")
    all_stations: bool = Field(default=False, description="Use it at every station (Super Admin): the default bank, "
                                                          "and the stations' own banks of this audience are switched off")

    @model_validator(mode="after")
    def _some(self):
        if not self.all_stations and not self.division_ids:
            raise ValueError("pick stations, or all stations")
        return self


class QuestionOut(ReadModel):
    id: uuid.UUID
    position: int
    text_en: str
    text_hi: str | None
    applies_ac: bool
    applies_non_ac: bool
    applies_gen: bool
    required: bool
    psi_weight: float | None
    answer_type: str = "rating"
    options: list[str] | None = None
    remarks_on_not_attended: bool = False
    remarks_on_values: list[int] | None = None


class QuestionBankOut(ReadModel):
    id: uuid.UUID
    division_id: uuid.UUID | None
    train_id: uuid.UUID | None = None  # a train's own bank (Train Master)
    audience: str
    name: str
    scale_min: int
    scale_max: int
    option_labels: list[str] | None = None
    option_scores: list[float] | None = None
    option_emojis: list[str] | None = None
    is_active: bool
    form_ac_id: uuid.UUID | None = None
    form_non_ac_id: uuid.UUID | None = None
    questions: list[QuestionOut]
    updated_at: datetime


# ---- paper forms (Masters > Feedback forms) ----------------------------------------------------------------

FORM_PDF_MAX = 5 * 1024 * 1024  # one page: a scan of the official form fits easily


class FormColumn(StrictModel):
    label: str = Field(min_length=1, max_length=40)
    marks: float = Field(ge=0, le=100)
    x: float = Field(ge=0, le=5000)


class FormRow(StrictModel):
    y: float = Field(ge=0, le=5000)


class FormField(StrictModel):
    key: str = Field(min_length=1, max_length=40)
    x: float = Field(ge=0, le=5000)
    y: float = Field(ge=0, le=5000)
    w: float = Field(default=200, gt=0, le=5000)
    size: float = Field(default=10, ge=4, le=40)
    align: Literal["left", "center", "right"] = "left"
    bold: bool = False


class FormBlank(StrictModel):
    x: float = Field(ge=0, le=5000)
    y: float = Field(ge=0, le=5000)
    w: float = Field(gt=0, le=5000)
    h: float = Field(gt=0, le=5000)


class FormLayout(StrictModel):
    """Where the answers go on the page, in PDF points from its top-left corner."""
    columns: list[FormColumn] = Field(min_length=2, max_length=10, description="Answer columns as on the page")
    rows: list[FormRow] = Field(min_length=1, max_length=40, description="One per rated item, top to bottom")
    fields: list[FormField] = Field(default_factory=list, max_length=60)
    blanks: list[FormBlank] = Field(default_factory=list, max_length=60)
    tick_size: float = Field(default=12, ge=4, le=40)

    @model_validator(mode="after")
    def _distinct(self):
        if len({c.label.strip().lower() for c in self.columns}) != len(self.columns):
            raise ValueError("answer columns must have different names")
        return self


class FeedbackFormIn(StrictModel):
    code: str = Field(min_length=1, max_length=40, description="As printed on the form, e.g. ANNEXURE-S4")
    name: str = Field(min_length=3, max_length=150)
    layout: FormLayout
    width: float = Field(gt=0, le=5000, description="Page size in PDF points")
    height: float = Field(gt=0, le=5000)
    pdf: str | None = Field(default=None, description="The one-page PDF, base64; required when creating")


class FeedbackFormOut(ReadModel):
    id: uuid.UUID
    code: str
    name: str
    width: float
    height: float
    layout: dict
    bank_count: int = 0
    updated_at: datetime


class FeedbackFormPage(StrictModel):
    pdf: str


class Rating(StrictModel):
    """One answer. rating: value on the bank's scale, and text = its remark when answered Not attended (migration
    0069, optional); choice: value = the 1-based option; checkbox: choices = the 1-based options ticked; text: text."""
    question_id: uuid.UUID
    value: int | None = None
    choices: list[int] | None = Field(default=None, max_length=10)
    text: str | None = Field(default=None, max_length=1000)

    @model_validator(mode="after")
    def _one(self):
        if self.text is not None:
            self.text = self.text.strip() or None
        if self.choices is not None:
            if len(set(self.choices)) != len(self.choices):
                raise ValueError("each option can be ticked once")
            self.choices = sorted(self.choices)
        given = sum(x is not None for x in (self.value, self.choices, self.text))
        # value + text: a rating with its remark (services/feedback._answer_problem keeps it to rating questions)
        if given != 1 and not (given == 2 and self.value is not None and self.text is not None):
            raise ValueError("give one of value, choices or text")
        return self


def _unique_ratings(v: list[Rating]) -> list[Rating]:
    if len({r.question_id for r in v}) != len(v):
        raise ValueError("one rating per question")
    return v


class PassengerFeedbackStart(Captured):
    id: uuid.UUID = Field(description="Device-generated UUID; idempotency key")
    journey_id: uuid.UUID
    coach_code: CoachCode
    journey_day: int = Field(ge=1, le=30)
    round_no: int | None = Field(default=None, ge=1, le=30, description="Train Master round the feedback is taken in")
    passenger_name: str = Field(min_length=2, max_length=100)
    mobile: Mobile
    pnr: str | None = Field(default=None, pattern=r"^[0-9]{10}$")
    seat_no: str | None = Field(default=None, max_length=10)
    ticket_no: str | None = Field(default=None, max_length=20, description="General coaches: the unreserved ticket number")


class PnrCheckIn(StrictModel):
    """A PNR checked against a journey, coach and day before any feedback is created."""
    journey_id: uuid.UUID
    coach_code: CoachCode
    journey_day: int = Field(ge=1, le=30)
    pnr: str = Field(pattern=r"^[0-9]{10}$")


class PnrCheckOut(StrictModel):
    ok: bool
    # True when PNR fetching is switched off app-wide (master settings): nothing was checked.
    skipped: bool = False
    reason: str | None = None
    coach_code: str
    ticket_coaches: list[str] = []
    checks: dict[str, str] = {}


class PnrRecheckIn(StrictModel):
    """POST /feedback/passenger/recheck-pnrs. Without a journey: every journey (Super Admin)."""
    journey_id: uuid.UUID | None = None


class PnrRecheckOut(StrictModel):
    checked: int
    valid: int
    invalid: int
    # Still to check: ask again. `stopped`: the PNR service did not answer (its reason).
    remaining: int
    stopped: str | None = None


class OtpSend(StrictModel):
    """Optional body of POST .../send-otp. `mobile`: the passenger's number as confirmed by the collector before
    a resend. A different number replaces the one on the record (the code then goes to it); the full number is
    only ever sent to the server, never returned."""
    mobile: Mobile | None = None


class OtpVerify(StrictModel):
    code: str = Field(pattern=r"^[0-9]{6}$")


class PassengerFeedbackComplete(StrictModel):
    ratings: list[Rating] = Field(min_length=1, max_length=20)
    comments: str | None = Field(default=None, max_length=2000)
    voice_media_id: uuid.UUID | None = None
    # The passenger's OTP, entered once the questions are answered. Required while the OTP is still awaiting
    # verification; the code is checked before the answers are stored.
    otp: str | None = Field(default=None, pattern=r"^[0-9]{4,8}$")
    # "Agree without OTP" (division policy passenger_otp_agree_allowed): the passenger agrees without the SMS
    # code; `otp` is then whatever the collector typed, kept as temp_otp and not checked.
    agree_without_otp: bool = False

    _u = field_validator("ratings")(_unique_ratings)


class VoidIn(StrictModel):
    reason: str = Field(min_length=3, max_length=200)


class RatingOut(ReadModel):
    question_id: uuid.UUID
    value: int | None
    choices: list[int] | None = None
    text: str | None = Field(default=None, validation_alias=AliasChoices("answer_text", "text"))


class PassengerFeedbackOut(ReadModel):
    id: uuid.UUID
    journey_id: uuid.UUID
    division_id: uuid.UUID
    bank_id: uuid.UUID
    coach_code: str
    coach_class: CoachClass
    journey_day: int
    round_no: int | None = None
    feedback_date: date
    passenger_name: str
    mobile_masked: str
    pnr: str | None
    seat_no: str | None
    ticket_no: str | None = None
    status: PassengerFeedbackStatus
    pnr_status: PnrStatus
    otp_status: OtpStatus
    void_reason: str | None
    comments: str | None
    voice_media_id: uuid.UUID | None
    ratings: list[RatingOut]
    collected_by_id: uuid.UUID
    device_timestamp: datetime
    server_timestamp: datetime
    verified_at: datetime | None
    completed_at: datetime | None
    # ---- the passenger's journey (Train Master and the PNR) ----
    direction: int | None = None
    train_no: str | None = None
    coach_source: str | None = None
    coach_verified: bool = False
    pnr_journey_date: date | None = None
    boarding_code: str | None = None
    alighting_code: str | None = None
    pnr_train_name: str | None = None
    pnr_class: str | None = None
    pnr_booking_status: str | None = None     # the passenger line, e.g. CNF/A1/17/SL
    pnr_coach: str | None = None
    pnr_berth_no: int | None = None
    pnr_berth_code: str | None = None
    pnr_chart_prepared: bool | None = None
    pnr_source: str | None = None
    # The provider's answer as kept (train, date, stations, class, chart, each passenger's status/coach/berth);
    # it holds no passenger names.
    pnr_details: dict | None = None
    # "Agree without OTP": the code the collector typed (never checked); None when the OTP was verified or not asked.
    temp_otp: str | None = None
    # Whether this record's division lets the collector use "Agree without OTP" (set on GET of one record).
    otp_agree_allowed: bool = False
    # SMS switched off app-wide (master settings, set on GET of one record): no code is sent and any 4-8 digit
    # code the collector types is accepted and kept as temp_otp.
    sms_disabled: bool = False
    # PNR re-check: 0 waiting (saved while PNR fetching was off), 1 re-checked, None not needed.
    repnr_check: int | None = None


class OtpSent(StrictModel):
    otp_status: OtpStatus
    # None when no code was sent (SMS switched off app-wide: any code is then accepted as a dummy OTP).
    expires_at: datetime | None
    sms_disabled: bool = False
    resend_available_at: datetime | None
    sends_remaining: int
    mobile_masked: str


class RailwayFeedbackIn(Captured):
    id: uuid.UUID
    journey_id: uuid.UUID
    railway_employee_id: str = Field(min_length=2, max_length=32)
    official_name: str = Field(min_length=2, max_length=100)
    designation: str | None = Field(default=None, max_length=100)
    coach_code: CoachCode | None = None
    journey_day: int = Field(ge=1, le=30)
    ratings: list[Rating] = Field(min_length=1, max_length=20)
    comments: str | None = Field(default=None, max_length=2000)

    _u = field_validator("ratings")(_unique_ratings)


class RailwayFeedbackOut(ReadModel):
    id: uuid.UUID
    journey_id: uuid.UUID
    division_id: uuid.UUID
    bank_id: uuid.UUID
    railway_employee_id: str
    official_name: str
    designation: str | None
    coach_code: str | None
    journey_day: int
    comments: str | None
    verification_status: str
    # When / by whom the current verification_status was set (null until reviewed). Devices use verified_at
    # to order status updates, so an older response never overwrites a newer review.
    verified_at: datetime | None = None
    verified_by_id: uuid.UUID | None = None
    ratings: list[RatingOut]
    created_by_id: uuid.UUID
    device_timestamp: datetime
    server_timestamp: datetime
