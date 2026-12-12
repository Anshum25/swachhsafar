"""Employee attendance (migration 0059): work locations, the Employee role, check-in / check-out within a location's
radius with a selfie, the employee's records and the manager's report, and the module being sold on its own."""

import uuid

import pytest

from app.errors import Forbidden
from app.models import RoleId
from app.security.principal import resolve_principal
from tests.factories import World, auth, make_client, make_division, make_user, now_iso, upload

API = "/api/v1/employee-attendance"
HOME = (23.100000, 79.900000)
NEAR = (23.100270, 79.900000)   # about 30 m north
FAR = (23.104500, 79.900000)    # about 500 m north


@pytest.fixture
def world(db, client):
    return World.build(db, client)


def _employee(world, name="emp", division=None):
    user = make_user(world.db, division or world.a, RoleId.EMPLOYEE, name)
    auth(user)
    return user


def _location(world, name="Head office", at=HOME, radius=100, employees=()):
    r = world.client.post(f"{API}/locations", headers=world.h("manager"), json=dict(
        division_id=str(world.a.id), name=name, latitude=at[0], longitude=at[1], radius_m=radius))
    assert r.status_code == 201, r.text
    loc = r.json()
    if employees:
        r = world.client.put(f"{API}/locations/{loc['id']}/employees", headers=world.h("manager"),
                             json={"user_ids": [str(u.id) for u in employees]})
        assert r.status_code == 200, r.text
        loc = r.json()
    return loc


def _capture(world, user, at, record_id=None):
    photo = upload(world.client, user, user.division_id, "employee_photo")
    return dict(id=str(record_id or uuid.uuid4()), device_timestamp=now_iso(), latitude=at[0], longitude=at[1],
                gps_accuracy_m=8, gps_timestamp=now_iso(), photo_media_id=photo,
                security={"platform": "web", "mock_location": False})


def _check_in(world, user, at, location=None):
    body = _capture(world, user, at)
    if location is not None:
        body["location_id"] = location["id"]
    return world.client.post(f"{API}/check-in", headers=auth(user), json=body)


def _check_out(world, user, record_id, at):
    return world.client.post(f"{API}/check-out", headers=auth(user), json=_capture(world, user, at, record_id))


def test_rights_of_each_role(world, db):
    emp = _employee(world)
    held = lambda u: {c for c in resolve_principal(db, u).permissions_in(world.a.id) if c.startswith("employee_attendance.")}  # noqa: E731
    assert held(emp) == {"employee_attendance.submit"}
    assert "media.upload" in resolve_principal(db, emp).permissions_in(world.a.id)
    assert held(world.manager) == {"employee_attendance.read", "employee_attendance.locations.manage"}
    assert held(world.jan) == set()
    assert held(world.sup) == set()
    # The Employee works nowhere else in the app.
    assert not {"journeys.read", "attendance.submit", "reports.read"} & resolve_principal(db, emp).permissions_in(world.a.id)


def test_office_without_the_module_has_none_of_it_and_no_employees(world, db):
    office = make_client(db, "OFF-EA2", enabled_modules=["attendance", "inspections"])
    division = make_division(db, "EA2", office)
    manager = make_user(db, division, RoleId.MANAGER, "ea-manager")
    p = resolve_principal(db, manager)
    assert not {c for c in p.permissions_in(division.id) if c.startswith("employee_attendance.")}
    with pytest.raises(Forbidden) as exc:
        p.require("employee_attendance.read", division.id)
    assert exc.value.code == "module_disabled"
    r = world.client.post("/api/v1/users", headers=world.h("sa"), json=dict(
        emp_id="EA2-E1", name="Office Person", mobile="9876500001", role_id=10, division_id=str(division.id), password="Str0ng-pass-123!"))
    assert r.status_code == 422 and r.json()["error"]["code"] == "module_disabled", r.text
    # ...and an office that has it can create them.
    r = world.client.post("/api/v1/users", headers=world.h("manager"), json=dict(
        emp_id="AAA-E1", name="Office Person", mobile="9876500002", role_id=10, division_id=str(world.a.id), password="Str0ng-pass-123!"))
    assert r.status_code == 201, r.text


def test_an_employee_is_never_journey_staff(world):
    emp = _employee(world)
    r = world.client.post("/api/v1/journeys", headers=world.h("manager"), json=dict(
        train_id=world.train["id"], journey_date=world.journey["journey_date"], supervisor_id=str(world.sup.id),
        staff_ids=[str(emp.id)]))
    assert r.status_code in (409, 422), r.text


def test_locations_and_their_employees(world):
    emp, other = _employee(world), _employee(world, "emp2")
    loc = _location(world, employees=[emp, other])
    assert {e["emp_id"] for e in loc["employees"]} == {emp.emp_id, other.emp_id}
    r = world.client.patch(f"{API}/locations/{loc['id']}", headers=world.h("manager"), json={"radius_m": 250, "name": "HQ"})
    assert r.status_code == 200 and r.json()["radius_m"] == 250 and r.json()["name"] == "HQ"
    assert world.client.patch(f"{API}/locations/{loc['id']}", headers=world.h("manager"), json={"radius_m": 5}).status_code == 422
    # Only Employees of the location's station.
    r = world.client.put(f"{API}/locations/{loc['id']}/employees", headers=world.h("manager"), json={"user_ids": [str(world.jan.id)]})
    assert r.status_code == 422 and r.json()["error"]["code"] == "not_employee"
    elsewhere = _employee(world, "emp_b", division=world.b)
    r = world.client.put(f"{API}/locations/{loc['id']}/employees", headers=world.h("manager"), json={"user_ids": [str(elsewhere.id)]})
    assert r.status_code == 422
    r = world.client.put(f"{API}/locations/{loc['id']}/employees", headers=world.h("manager"), json={"user_ids": [str(emp.id)]})
    assert [e["id"] for e in r.json()["employees"]] == [str(emp.id)]
    # Names are unique per station; an employee and a janitor cannot manage locations.
    r = world.client.post(f"{API}/locations", headers=world.h("manager"), json=dict(
        division_id=str(world.a.id), name="HQ", latitude=1, longitude=1))
    assert r.status_code == 409
    assert world.client.post(f"{API}/locations", headers=auth(emp), json=dict(
        division_id=str(world.a.id), name="X", latitude=1, longitude=1)).status_code == 403
    assert world.client.get(f"{API}/locations", headers=world.h("jan")).status_code == 403
    assert len(world.client.get(f"{API}/locations", headers=world.h("manager")).json()) == 1


def test_check_in_and_out_within_the_area(world):
    emp = _employee(world)
    me = world.client.get(f"{API}/me", headers=auth(emp)).json()
    assert me["locations"] == [] and me["can_check_in"] is False
    r = _check_in(world, emp, NEAR)
    assert r.status_code == 422 and r.json()["error"]["code"] == "no_work_location"

    _location(world, employees=[emp])
    me = world.client.get(f"{API}/me", headers=auth(emp)).json()
    assert me["can_check_in"] is True and me["open"] is None and len(me["locations"]) == 1

    r = _check_in(world, emp, FAR)
    assert r.status_code == 422, r.text
    err = r.json()["error"]
    assert err["code"] == "outside_area" and 450 < err["details"]["distance_m"] < 550 and err["details"]["radius_m"] == 100

    r = _check_in(world, emp, NEAR)
    assert r.status_code == 201, r.text
    rec = r.json()
    assert rec["status"] == "checked_in" and 20 < rec["check_in_distance_m"] < 40 and rec["check_out_at"] is None
    me = world.client.get(f"{API}/me", headers=auth(emp)).json()
    assert me["open"]["id"] == rec["id"] and me["can_check_in"] is False and me["today_record"]["id"] == rec["id"]

    r = _check_in(world, emp, NEAR)
    assert r.status_code == 409 and r.json()["error"]["code"] == "already_checked_in"
    r = _check_out(world, emp, rec["id"], FAR)
    assert r.status_code == 422 and r.json()["error"]["code"] == "outside_area"
    r = _check_out(world, emp, rec["id"], HOME)
    assert r.status_code == 200, r.text
    done = r.json()
    assert done["status"] == "done" and done["check_out_at"] and done["minutes"] == 0 and done["check_out_photo_media_id"]

    me = world.client.get(f"{API}/me", headers=auth(emp)).json()
    assert me["open"] is None and me["today_record"]["status"] == "done" and me["can_check_in"] is False
    r = _check_in(world, emp, NEAR)
    assert r.status_code == 409 and r.json()["error"]["code"] == "already_done"
    r = _check_out(world, emp, rec["id"], HOME)
    assert r.status_code == 409 and r.json()["error"]["code"] == "already_checked_out"


def test_a_check_in_and_out_at_each_of_two_locations_a_day(world, db):
    """Migration 0060: given two locations, the employee checks in and out at each the same day, one at a time."""
    from datetime import timedelta

    from app.models import EmployeeAttendance

    emp = _employee(world)
    head = _location(world, "HEAD", employees=[emp])
    test = _location(world, "TEST", employees=[emp])  # the same point: the employee chooses
    other = _location(world, "Elsewhere")  # not theirs

    r = _check_in(world, emp, NEAR, other)
    assert r.status_code == 422 and r.json()["error"]["code"] == "not_your_location"
    r = _check_in(world, emp, NEAR, test)
    assert r.status_code == 201, r.text
    first = r.json()
    assert first["location_id"] == test["id"]
    r = _check_in(world, emp, NEAR, head)  # still checked in at TEST
    assert r.status_code == 409 and r.json()["error"]["code"] == "already_checked_in" and "TEST" in r.json()["error"]["message"]
    assert _check_out(world, emp, first["id"], NEAR).status_code == 200

    me = world.client.get(f"{API}/me", headers=auth(emp)).json()
    assert me["can_check_in"] is True and [v["location_id"] for v in me["visits"]] == [test["id"]]
    r = _check_in(world, emp, NEAR, test)  # TEST is done for today
    assert r.status_code == 409 and r.json()["error"]["code"] == "already_done"
    r = _check_in(world, emp, NEAR, head)
    assert r.status_code == 201, r.text
    second = r.json()
    assert _check_out(world, emp, second["id"], NEAR).status_code == 200
    me = world.client.get(f"{API}/me", headers=auth(emp)).json()
    assert me["can_check_in"] is False and {v["location_id"] for v in me["visits"]} == {head["id"], test["id"]}
    r = _check_in(world, emp, NEAR)  # an older app, sending no location: every one is done
    assert r.status_code == 409 and r.json()["error"]["code"] == "already_done"

    # The report: a row per location, each with the day's total (90 + 30 minutes).
    for rid, minutes in ((first["id"], 90), (second["id"], 30)):
        rec = db.get(EmployeeAttendance, uuid.UUID(rid))
        rec.check_in_at = rec.check_out_at - timedelta(minutes=minutes)
    db.commit()
    rows = world.client.get(f"{API}/records", headers=world.h("manager"), params={"division_id": str(world.a.id)}).json()["items"]
    assert sorted(r["minutes"] for r in rows) == [30, 90] and {r["day_minutes"] for r in rows} == {120}
    rows = world.client.get(f"{API}/records", headers=world.h("manager"),
                            params={"division_id": str(world.a.id), "location_id": head["id"]}).json()["items"]
    assert len(rows) == 1 and rows[0]["day_minutes"] == 120  # the day's total, whatever the filter


def test_an_older_app_checks_in_at_the_nearest_location_not_yet_visited(world):
    emp = _employee(world)
    near = _location(world, "Near", at=HOME, employees=[emp])
    _location(world, "Far", at=FAR, radius=100, employees=[emp])
    r = _check_in(world, emp, NEAR)
    assert r.status_code == 201 and r.json()["location_id"] == near["id"]
    assert _check_out(world, emp, r.json()["id"], NEAR).status_code == 200
    r = _check_in(world, emp, NEAR)  # Near is done; Far is the one left, and it is 470 m away
    assert r.status_code == 422 and r.json()["error"]["code"] == "outside_area" and r.json()["error"]["details"]["location_name"] == "Far"


def test_a_selfie_is_required_and_a_mock_location_refused(world):
    emp = _employee(world)
    _location(world, employees=[emp])
    body = _capture(world, emp, NEAR)
    body.pop("photo_media_id")
    assert world.client.post(f"{API}/check-in", headers=auth(emp), json=body).status_code == 422
    body = _capture(world, emp, NEAR)
    body["security"]["mock_location"] = True
    r = world.client.post(f"{API}/check-in", headers=auth(emp), json=body)
    assert r.status_code == 422 and r.json()["error"]["code"] == "mock_location"


def test_a_retried_check_in_is_answered_once(world):
    emp = _employee(world)
    _location(world, employees=[emp])
    body = _capture(world, emp, NEAR)
    first = world.client.post(f"{API}/check-in", headers=auth(emp), json=body)
    again = world.client.post(f"{API}/check-in", headers=auth(emp), json=body)
    assert first.status_code == 201 and again.status_code == 201 and again.json()["id"] == first.json()["id"]


def test_records_for_the_employee_and_the_report_for_the_manager(world):
    emp, other = _employee(world), _employee(world, "emp2")
    _location(world, employees=[emp, other])
    mine = _check_in(world, emp, NEAR).json()
    _check_in(world, other, HOME)

    own = world.client.get(f"{API}/records", headers=auth(emp), params={"mine": "true"}).json()
    assert [r["id"] for r in own["items"]] == [mine["id"]] and own["total"] == 1
    # The report is the manager's: an employee cannot read everyone's.
    assert world.client.get(f"{API}/records", headers=auth(emp)).status_code == 403
    report = world.client.get(f"{API}/records", headers=world.h("manager")).json()
    assert report["total"] == 2 and {r["user_name"] for r in report["items"]} == {emp.name, other.name}
    one = world.client.get(f"{API}/records", headers=world.h("manager"), params={"user_id": str(emp.id)}).json()
    assert [r["id"] for r in one["items"]] == [mine["id"]]
    assert world.client.get(f"{API}/records", headers=world.h("manager_b")).json()["total"] == 0
    # The manager can open the selfie; another employee cannot.
    assert world.client.get(f"/api/v1/media/{mine['check_in_photo_media_id']}/download", headers=world.h("manager")).status_code == 200
    assert world.client.get(f"/api/v1/media/{mine['check_in_photo_media_id']}/download", headers=auth(other)).status_code in (403, 404)
