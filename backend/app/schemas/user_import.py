"""Bulk user import (POST /users/import).

The web app reads the spreadsheet (CSV, CSV.gz or XLSX), lets the administrator map its columns onto these
fields, and sends the rows as text. Every field is a loose string here on purpose: a bad value in one row must
come back as that row's error or warning, not as a 422 that rejects the whole file. services/user_import.py
does the real checking, row by row."""

import uuid
from typing import Literal

from pydantic import Field

from app.schemas.common import StrictModel

MAX_IMPORT_ROWS = 2000
_S = Field(default=None, max_length=2000)


class UserImportRow(StrictModel):
    row: int = Field(ge=1, description="Row number in the source file, echoed in the result")
    emp_id: str | None = Field(default=None, max_length=200)
    username: str | None = Field(default=None, max_length=200, description="Blank: the mobile number")
    name: str | None = Field(default=None, max_length=500)
    name_hindi: str | None = _S
    role: str | None = Field(default=None, max_length=100, description="1-6 or a role name")
    email: str | None = _S
    mobile: str | None = _S
    gender: str | None = _S
    designation: str | None = _S
    lang: str | None = _S
    status: str | None = Field(default=None, max_length=100, description="active/inactive, or legacy 1/0/2")
    password: str | None = Field(default=None, max_length=256, description="Plain password, at least 8 characters")
    password_md5: str | None = Field(default=None, max_length=100, description="Legacy unsalted MD5 hex digest")
    father_name: str | None = _S
    birth_date: str | None = _S
    first_engaged_on: str | None = _S
    rail_reg_id: str | None = _S
    aadhaar_number: str | None = _S
    education: str | None = _S
    address: str | None = Field(default=None, max_length=4000)


class UserImportIn(StrictModel):
    division_id: uuid.UUID
    dry_run: bool = True
    update_existing: bool = False
    rows: list[UserImportRow] = Field(min_length=1, max_length=MAX_IMPORT_ROWS)


class UserImportRowResult(StrictModel):
    row: int
    emp_id: str | None
    name: str | None
    action: Literal["create", "update", "skip", "error"]
    messages: list[str] = []


class UserImportOut(StrictModel):
    dry_run: bool
    created: int
    updated: int
    skipped: int
    errors: int
    results: list[UserImportRowResult]
