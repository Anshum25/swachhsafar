"""Sign-in by username: who has which one, what may be one, and what existing employees were given (0052)."""

import uuid
from datetime import UTC, datetime, timedelta

import sqlalchemy as sa

from app.models import RoleId, User
from app.services import usernames
from tests.conftest import SQLITE, run_migrations
from tests.factories import make_user
from tests.test_security import login

API = "/api/v1"
PW = "Platform-9-and-3quarters"


def _new(world, **extra):
    body = dict(emp_id="U1", name="New Person", role_id=5, division_id=str(world.a.id)) | extra
    return world.client.post(f"{API}/users", headers=world.h("manager"), json=body)


def test_sign_in_with_username_email_or_employee_id(world):
    r = _new(world, username="Ramesh.K", email="ramesh@example.org", password=PW)
    assert r.status_code == 201 and r.json()["username"] == "ramesh.k", r.text
    for typed in ("ramesh.k", " RAMESH.K ", "ramesh@example.org", "U1"):
        assert login(world.client, typed, PW).status_code == 200, typed
    r = login(world.client, "ramesh.k", "wrong-password-1")
    assert r.status_code == 401 and r.json()["error"]["message"] == "Username or password is incorrect."


def test_a_username_alone_is_enough_for_a_sign_in(world):
    out = _new(world, username="ramesh").json()
    assert out["signin"] == "created" and login(world.client, "ramesh", out["temp_password"]).status_code == 200


def test_the_mobile_is_the_username_when_none_is_given(world):
    out = _new(world, mobile="9876500011", password=PW).json()
    assert out["username"] == "9876500011" and login(world.client, "9876500011", PW).status_code == 200
    # Entered later, for somebody who had neither.
    late = _new(world, emp_id="U2").json()
    assert late["username"] is None and late["signin"] is None
    out = world.client.patch(f"{API}/users/{late['id']}", headers=world.h("manager"), json={"mobile": "9876500012"}).json()
    assert out["username"] == "9876500012"
    # A username once set does not move with the mobile number.
    out = world.client.patch(f"{API}/users/{late['id']}", headers=world.h("manager"), json={"mobile": "9876500013"}).json()
    assert (out["username"], out["mobile"]) == ("9876500012", "9876500013")


def test_a_username_means_one_person(world):
    first = _new(world, emp_id="EMP-1", username="ramesh", mobile="9876500021").json()
    for n, name in enumerate(("RAMESH", "emp-1", "9876500021")):  # their username, Employee ID, mobile
        r = _new(world, emp_id=f"N{n}", username=name)
        assert r.status_code == 409 and r.json()["error"]["code"] == "username_taken", name
        assert r.json()["error"]["details"][0]["loc"] == ["body", "username"]
    assert _new(world, emp_id="Ramesh").status_code == 409  # an Employee ID signs in too
    other = _new(world, emp_id="U9").json()
    url = f"{API}/users/{other['id']}"
    assert world.client.patch(url, headers=world.h("manager"), json={"username": "ramesh"}).status_code == 409
    assert world.client.patch(url, headers=world.h("manager"), json={"username": "Suresh_1"}).json()["username"] == "suresh_1"
    # Free again once its owner is deleted.
    world.client.post(f"{API}/users/{first['id']}/status", headers=world.h("manager"), json={"status": "deleted"})
    assert world.client.patch(url, headers=world.h("manager"), json={"username": "ramesh"}).status_code == 200


def test_what_a_username_may_look_like(world):
    for bad in ("ab", "with space", "a@b.com", "-dash", "x" * 51):
        assert _new(world, username=bad).status_code == 422, bad


def test_search_finds_the_username(world):
    _new(world, username="findme.now")
    found = world.client.get(f"{API}/users?q=FINDME", headers=world.h("manager")).json()["items"]
    assert [u["username"] for u in found] == ["findme.now"]


def test_import_takes_usernames_and_falls_back_to_the_mobile(world, db):
    rows = [dict(row=2, emp_id="I1", name="Own Name", role="5", username="Own.Name", mobile="9000000011"),
            dict(row=3, emp_id="I2", name="By Mobile", role="5", mobile="9000000012"),
            dict(row=4, emp_id="I3", name="Same Name", role="5", username="own.name", mobile="9000000013"),
            dict(row=5, emp_id="own.name", name="Clashing Id", role="5")]
    r = world.client.post(f"{API}/users/import", headers=world.h("manager"),
                          json=dict(division_id=str(world.a.id), dry_run=False, rows=rows))
    out = r.json()
    assert [x["action"] for x in out["results"]] == ["create", "create", "create", "error"], r.text
    assert any("used by another" in m for m in out["results"][2]["messages"])
    db.rollback()
    got = dict(db.execute(sa.select(User.emp_id, User.username).where(User.emp_id.in_(["I1", "I2", "I3"]))).all())
    assert got == {"I1": "own.name", "I2": "9000000012", "I3": "9000000013"}


def test_super_admin_names_are_numbered(world, db):
    assert usernames.for_super_admin(db) == "superadmin"
    make_user(db, world.a, RoleId.SUPER_ADMIN, "sa-two").username = "superadmin"
    db.commit()
    assert usernames.for_super_admin(db) == "superadmin2"


def test_0052_gives_existing_employees_a_username(request, tmp_path):
    if SQLITE:
        url = f"sqlite:///{(tmp_path / 'pre0052.db').as_posix()}"
    else:
        server, url_for = request.getfixturevalue("pg")
        server.psql("DROP DATABASE IF EXISTS swachh_pre0052 WITH (FORCE);")
        server.psql("CREATE DATABASE swachh_pre0052;")
        url = url_for("swachh_pre0052")
    run_migrations(url, "0051")
    engine = sa.create_engine(url)
    now = datetime(2026, 12, 1, tzinfo=UTC)
    div = uuid.uuid4()
    uid = (lambda v: v) if not SQLITE else (lambda v: v.hex)
    with engine.begin() as conn:
        client = uuid.uuid4()
        conn.execute(sa.text("INSERT INTO clients (id, name, office_id, status, created_at, updated_at) "
                             "VALUES (:i, 'Office', 'OFF', 'active', :n, :n)"), dict(i=uid(client), n=str(now)))
        conn.execute(sa.text("INSERT INTO divisions (id, code, name, client_id, kind, is_active, created_at, updated_at) "
                             "VALUES (:i, 'PRE', 'Pre', :c, 'station', true, :n, :n)"), dict(i=uid(div), c=uid(client), n=str(now)))
        people = [("SA1", 1, "9000000001", "active"), ("SA2", 1, None, "active"), ("E1", 5, "9000000002", "active"),
                  ("E2", 5, None, "active"), ("E3", 4, "9000000003", "inactive"), ("E4", 5, "9000000004", "deleted"),
                  ("E5", 5, "9000000005", "active"), ("9000000005", 5, "9000000006", "active")]
        for n, (emp, role, mobile, status) in enumerate(people):
            conn.execute(sa.text("INSERT INTO users (id, emp_id, name, mobile, lang, role_id, division_id, status, created_at, updated_at) "
                                 "VALUES (:i, :e, 'Person', :m, 'en', :r, :d, :s, :t, :t)"),
                         dict(i=uid(uuid.uuid4()), e=emp, m=mobile, r=role, d=uid(div), s=status, t=str(now + timedelta(minutes=n))))
    run_migrations(url)
    with engine.connect() as conn:
        assert dict(conn.execute(sa.text("SELECT emp_id, username FROM users")).tuples().all()) == {
            "SA1": "superadmin", "SA2": "superadmin2", "E1": "9000000002", "E2": None, "E3": "9000000003", "E4": None,
            "E5": None,  # their number is somebody else's Employee ID
            "9000000005": "9000000006"}
    run_migrations(url, "0051", "downgrade")
    with engine.connect() as conn:
        assert "username" not in {c["name"] for c in sa.inspect(conn).get_columns("users")}
    engine.dispose()


def test_an_administrator_corrects_an_employee_id(world):
    out = _new(world, username="ramesh", password=PW).json()
    url = f"{API}/users/{out['id']}"
    r = world.client.patch(url, headers=world.h("manager"), json={"emp_id": " U1-NEW "})
    assert r.status_code == 200, r.text
    assert r.json()["emp_id"] == "U1-NEW"
    assert login(world.client, "u1-new", PW).status_code == 200  # the new ID signs in
    assert login(world.client, "U1", PW).status_code == 401
    # Not another employee's Employee ID (in any letter case) or username.
    other = _new(world, emp_id="U2", username="suresh").json()
    for clash in ("u2", "SURESH"):
        r = world.client.patch(url, headers=world.h("manager"), json={"emp_id": clash})
        assert r.status_code == 409 and r.json()["error"]["code"] == "duplicate", clash
    # Its own username is fine, and the change is audited.
    assert world.client.patch(url, headers=world.h("manager"), json={"emp_id": "Ramesh"}).status_code == 200
    from app.models import AuditLog
    world.db.rollback()
    rows = world.db.scalars(sa.select(AuditLog).where(AuditLog.action == "user.update", AuditLog.entity_id == out["id"])).all()
    assert any("emp_id" in (a.changes or {}) for a in rows)
    assert other["emp_id"] == "U2"
