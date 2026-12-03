"""Bulk user import (POST /users/import), with rows shaped like the old Swachh Safar export."""

import hashlib

from sqlalchemy import select

from app.models import EmployeeKyc, User, UserCredential
from app.security import passwords
from tests.test_security import DEVICE, cap

API = "/api/v1/users/import"
OLD_PASSWORD = "durg@123"


def _rows():
    return [
        # Legacy MD5 password, legacy role id, "0000-00-00" date, full Aadhaar (only last 4 kept).
        {"row": 2, "emp_id": "DURG/13", "name": "Test Worker One", "role": "5", "mobile": "9000000001", "gender": "M",
         "status": "1", "password_md5": hashlib.md5(OLD_PASSWORD.encode()).hexdigest(), "birth_date": "0000-00-00",
         "first_engaged_on": "2026-11-03", "aadhaar_number": "123456781234", "father_name": "Test Father"},
        # No password (MD5 of empty), role by name, inactive.
        {"row": 3, "emp_id": "DURG/21", "name": "Test Worker Two", "role": "Janitor", "mobile": "9000000002",
         "status": "0", "password_md5": "d41d8cd98f00b204e9800998ecf8427e", "email": "not-an-email"},
        {"row": 4, "emp_id": "DURG/99", "name": "Gone Person", "role": "5", "status": "2"},  # deleted in source
        {"row": 5, "emp_id": "DURG/50", "name": "Bad Role", "role": "9"},
        {"row": 6, "emp_id": "DURG/13", "name": "Duplicate", "role": "5"},
        {"row": 7, "emp_id": "DURG/60", "name": "Too High", "role": "Admin"},  # a manager may not create admins
    ]


def test_dry_run_reports_each_row_and_changes_nothing(world, db):
    r = world.client.post(API, headers=world.h("manager"), json={"division_id": str(world.a.id), "rows": _rows()})
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["dry_run"] is True
    assert [x["action"] for x in out["results"]] == ["create", "create", "skip", "error", "error", "error"]
    assert (out["created"], out["skipped"], out["errors"]) == (2, 1, 3)
    assert any("not valid" in m for m in out["results"][1]["messages"])
    db.rollback()
    assert db.scalar(select(User).where(User.emp_id == "DURG/13")) is None


def test_import_creates_users_keeps_legacy_password_and_rehashes_it(world, db):
    body = {"division_id": str(world.a.id), "dry_run": False, "rows": _rows()}
    r = world.client.post(API, headers=world.h("admin"), json=body)
    assert r.status_code == 200 and r.json()["created"] == 2, r.text
    db.rollback()
    u = db.scalar(select(User).where(User.emp_id == "DURG/13"))
    assert u.division_id == world.a.id and u.role_id == 5 and u.status == "active" and u.mobile == "9000000001"
    kyc = db.get(EmployeeKyc, u.id)
    assert kyc.aadhaar_last4 == "1234" and kyc.birth_date is None and str(kyc.first_engaged_on) == "2026-11-03"
    assert db.get(UserCredential, u.id).password_hash.startswith("md5$")
    other = db.scalar(select(User).where(User.emp_id == "DURG/21"))
    assert other.status == "inactive" and other.email is None and db.get(UserCredential, other.id) is None

    r = world.client.post("/api/v1/auth/login", json=dict(username="DURG/13", password=OLD_PASSWORD,
                                                          captcha=cap(world.client), device=DEVICE))
    assert r.status_code == 200, r.text
    db.rollback()
    assert db.get(UserCredential, u.id).password_hash.startswith("scrypt$")

    # Running it again skips what exists; with update_existing it updates instead.
    again = world.client.post(API, headers=world.h("admin"), json=body).json()
    assert again["created"] == 0 and again["results"][0]["action"] == "skip"
    body["update_existing"] = True
    body["rows"] = [{"row": 2, "emp_id": "durg/13", "name": "Test Worker One Thakur", "role": "5", "status": "active"}]
    upd = world.client.post(API, headers=world.h("admin"), json=body).json()
    assert upd["updated"] == 1, upd
    db.rollback()
    assert db.get(User, u.id).name == "Test Worker One Thakur"


def test_import_needs_users_manage_in_that_division(world):
    body = {"division_id": str(world.a.id), "rows": _rows()}
    assert world.client.post(API, headers=world.h("sup"), json=body).status_code == 403
    assert world.client.post(API, headers=world.h("manager_b"), json=body).status_code == 403


def test_empty_md5_is_never_a_password():
    assert passwords.legacy_md5_hash("d41d8cd98f00b204e9800998ecf8427e") is None
    assert not passwords.verify_password("md5$v=1$d41d8cd98f00b204e9800998ecf8427e", "").ok
