import uuid
from datetime import datetime

from typing import Literal

from pydantic import BaseModel, Field, field_validator

from app.models.clients import GATEABLE_MODULES, ClientStatus, LedgerReason
from app.schemas.common import Mobile, ReadModel, StrictModel

# A module key: one of GATEABLE_MODULES, checked by _unique_modules. Not a fixed Literal here, which fell behind
# the catalog (garbage, watering, employee_attendance were refused with "Request validation failed").
ModuleKey = str


def _unique_modules(v: list[str]) -> list[str]:
    unknown = [m for m in v if m not in GATEABLE_MODULES]
    if unknown:
        raise ValueError(f"unknown modules: {', '.join(sorted(unknown))}")
    # Stored in catalog order, so two equivalent subscriptions are the same JSON and diff cleanly.
    return [m for m in GATEABLE_MODULES if m in set(v)]


class ClientCreate(StrictModel):
    office_id: str = Field(min_length=2, max_length=32, pattern=r"^[A-Z0-9][A-Z0-9_-]*$")
    name: str = Field(min_length=2, max_length=150)
    contact_name: str | None = Field(default=None, max_length=100)
    contact_mobile: Mobile | None = None
    contact_email: str | None = Field(default=None, max_length=254)
    gstin: str | None = Field(default=None, min_length=15, max_length=15, pattern=r"^[0-9A-Z]{15}$")
    address: str | None = Field(default=None, max_length=1000)
    enabled_modules: list[ModuleKey] = Field(default_factory=list)
    # The wallet starts empty: credits only ever arrive through a recorded top-up, so the ledger always
    # explains the balance.
    credit_per_journey: int = Field(default=1, ge=0, le=1000)
    low_credit_threshold: int = Field(default=10, ge=0, le=100000)
    # Where the office works (railway station list); can also be set later on the office's page.
    state: str | None = Field(default=None, min_length=1, max_length=60)
    city: str | None = Field(default=None, min_length=1, max_length=100)

    @field_validator("enabled_modules")
    @classmethod
    def _modules(cls, v: list[str]) -> list[str]:
        return _unique_modules(v)


class ClientUpdate(StrictModel):
    name: str | None = Field(default=None, min_length=2, max_length=150)
    contact_name: str | None = Field(default=None, max_length=100)
    contact_mobile: Mobile | None = None
    contact_email: str | None = Field(default=None, max_length=254)
    gstin: str | None = Field(default=None, min_length=15, max_length=15, pattern=r"^[0-9A-Z]{15}$")
    address: str | None = Field(default=None, max_length=1000)
    status: ClientStatus | None = None
    low_credit_threshold: int | None = Field(default=None, ge=0, le=100000)
    # Where the office works: a state and city of the railway station list (services/clients.update_client
    # checks them). Its Admin then picks this city's stations and trains (services/railway.py).
    state: str | None = Field(default=None, min_length=1, max_length=60)
    city: str | None = Field(default=None, min_length=1, max_length=100)


class ClientModulesIn(StrictModel):
    """The whole subscription, replaced as a set -- there is no add/remove, so what is sent is what the
    client has. An empty list leaves only the always-on platform: users, master data, journeys, media."""

    enabled_modules: list[ModuleKey]

    @field_validator("enabled_modules")
    @classmethod
    def _modules(cls, v: list[str]) -> list[str]:
        return _unique_modules(v)


class CreditRateIn(StrictModel):
    """What one journey costs this client, from now on. Journeys already charged are not re-priced."""

    credit_per_journey: int = Field(ge=0, le=1000)
    note: str | None = Field(default=None, max_length=500)


class CreditTopUpIn(StrictModel):
    credits: int = Field(gt=0, le=1_000_000, description="Credits to add; the client has paid for these")
    reference: str | None = Field(default=None, max_length=100, description="Payment reference the office recorded")
    note: str | None = Field(default=None, max_length=500)


class CreditAdjustIn(StrictModel):
    """A correction, in either direction, with a reason. Cannot take a balance below zero."""

    delta: int = Field(ge=-1_000_000, le=1_000_000)
    note: str = Field(min_length=3, max_length=500)

    @field_validator("delta")
    @classmethod
    def _non_zero(cls, v: int) -> int:
        if v == 0:
            raise ValueError("delta must not be zero")
        return v


class ClientOut(ReadModel):
    id: uuid.UUID
    office_id: str
    name: str
    contact_name: str | None
    contact_mobile: str | None
    contact_email: str | None
    gstin: str | None
    address: str | None
    status: ClientStatus
    enabled_modules: list[str]
    credit_balance: int
    credit_per_journey: int
    low_credit_threshold: int
    state: str | None = None
    city: str | None = None
    setup_completed_at: datetime | None = None
    updated_at: datetime


class ClientSummary(ReadModel):
    """What a signed-in user is told about their own client: the modules to show, and the wallet state so
    an administrator can see a top-up coming. Not the contact or billing details."""

    id: uuid.UUID
    office_id: str
    name: str
    status: ClientStatus
    # Everything this client may use, subscription plus always-on, so the device needs no second list.
    modules: list[str]
    credit_balance: int
    credit_per_journey: int
    low_credit: bool
    # Where the office works and whether its Admin has picked its stations and trains yet: the app asks
    # them to, once the Super Admin has set the state and city.
    state: str | None = None
    city: str | None = None
    setup_completed_at: datetime | None = None


class CreditLedgerOut(ReadModel):
    id: uuid.UUID
    created_at: datetime
    delta: int
    balance_after: int
    reason: LedgerReason
    journey_id: uuid.UUID | None
    reference: str | None
    note: str | None
    created_by_id: uuid.UUID | None
    is_system: bool


class WalletOut(BaseModel):
    """An office's wallet at a glance (services/clients.wallet_summary)."""

    client_id: uuid.UUID
    office_id: str
    name: str
    status: ClientStatus
    credit_balance: int
    credit_per_journey: int
    low_credit_threshold: int
    low_credit: bool
    # How many more journeys the balance pays for at the current rate; None when journeys are free.
    journeys_covered: int | None
    added_this_month: int
    spent_this_month: int
    # Planned journeys from today on that are not paid for yet: only ones planned under the earlier
    # start-day rule (new ones are paid when created).
    upcoming_journeys: int
    upcoming_cost: int
    recent: list[CreditLedgerOut]


__all__ = [
    "ClientCreate",
    "ClientModulesIn",
    "ClientOut",
    "ClientSummary",
    "ClientUpdate",
    "CreditAdjustIn",
    "CreditLedgerOut",
    "CreditRateIn",
    "CreditTopUpIn",
    "ModuleKey",
]


# ---- paper feedback forms (Masters > Feedback forms; Reports > Feedback forms) ----

# What a detail line at the foot of a form is filled with (src/pages/ops/feedbackForms.js DETAIL_FIELDS).
DetailField = Literal["passenger_name", "journey_date", "pnr", "train_no", "mobile", "coach_berth", "coach", "berth",
                      "official_name", "employee_id", "designation", "feedback_time", "blank"]
_LOGO_PREFIXES = ("data:image/png;base64,", "data:image/jpeg;base64,")


class FeedbackFormDetail(StrictModel):
    label: str = Field(min_length=1, max_length=80)
    field: DetailField


class FeedbackFormTemplate(StrictModel):
    """The words above and below the table of one paper form. Empty (None): the railway's own wording, kept in the
    app (feedbackForms.js FORM_TEXT). The table itself is the question bank's: not stored."""

    annexure: str | None = Field(default=None, max_length=60)
    title: str | None = Field(default=None, max_length=400)
    subtitle: str | None = Field(default=None, max_length=400)  # a line under the title, e.g. a contract reference
    intro: str | None = Field(default=None, max_length=4000)  # the letter above the table; a blank line between paragraphs
    table_heading: str | None = Field(default=None, max_length=200)
    items_heading: str | None = Field(default=None, max_length=100)
    # The two rows under the table: "For office use only", then the scores of each answer and their PSI.
    office_label: str | None = Field(default=None, max_length=100)
    scores_label: str | None = Field(default=None, max_length=100)
    psi_label: str | None = Field(default=None, max_length=100)
    psi_heading: str | None = Field(default=None, max_length=200)
    psi_note: str | None = Field(default=None, max_length=1000)  # {max}: maximum marks, {marks}: the marks of each answer
    details: list[FeedbackFormDetail] | None = Field(default=None, max_length=12)
    signature: str | None = Field(default=None, max_length=600)
    footer: str | None = Field(default=None, max_length=600)
    logo: str | None = Field(default=None, max_length=400_000)  # PNG / JPEG data URL, printed top centre

    @field_validator("logo")
    @classmethod
    def _logo_is_an_image(cls, v: str | None) -> str | None:
        if v and not v.startswith(_LOGO_PREFIXES):
            raise ValueError("the logo must be a PNG or JPEG image")
        return v or None


class FeedbackForms(StrictModel):
    """An office's four forms and where each is used: Reports > Feedback forms offers a station only the forms
    assigned to it. AC, Non-AC and SMC are assigned to stations: a list names them, None is every station of the
    office (ones added later too; for AC and Non-AC every station not on the SMC form). AC and Non-AC start in every
    station, SMC in none. Vande Bharat is assigned to trains with their own question bank (vb_train_ids): their
    feedback prints on it, in their stations; None (the start) is any train named Vande Bharat."""

    ac: FeedbackFormTemplate = Field(default_factory=FeedbackFormTemplate)   # AC coaches (ANNEXURE-S4)
    nac: FeedbackFormTemplate = Field(default_factory=FeedbackFormTemplate)  # Non-AC coaches (ANNEXURE-TS-13)
    vb: FeedbackFormTemplate = Field(default_factory=FeedbackFormTemplate)   # Vande Bharat trains (ANNEXURE-TS-12)
    smc: FeedbackFormTemplate = Field(default_factory=FeedbackFormTemplate)  # SMC (Annexure-S2)
    ac_division_ids: list[uuid.UUID] | None = Field(default=None, max_length=500)
    nac_division_ids: list[uuid.UUID] | None = Field(default=None, max_length=500)
    smc_division_ids: list[uuid.UUID] | None = Field(default_factory=list, max_length=500)
    vb_train_ids: list[uuid.UUID] | None = Field(default=None, max_length=500)


class FeedbackFormTrain(ReadModel):
    """A train of the office that can be given the Vande Bharat form: one with its own question bank, or one
    already given it."""

    id: uuid.UUID
    division_id: uuid.UUID
    train_no: str
    name: str | None = None
    own_bank: bool  # it has its own active question bank (Train Master)


class FeedbackFormsOut(FeedbackForms):
    """The office's forms as read, with the trains the Vande Bharat form can be given."""

    bank_trains: list[FeedbackFormTrain] = Field(default_factory=list)
