"""Multi-station users (user_divisions) and the Division Manager role."""

from datetime import timedelta

import pytest
from sqlalchemy import select

from app.models import AuditLog, Client, RoleId, UserDivision
from app.timeutil import today_ist
from tests.factories import auth, make_division, make_user

API = "/api/v1"


@pytest.fixture
def c(world, db):
    """A second station of office A (world.b is another office), picked for the office's Admin: an Admin sees
    and manages only the stations picked for them (security/principal.resolve_principal)."""
    division = make_division(db, "CCC", client=db.get(Client, world.a.client_id))
    db.add(UserDivision(user_id=world.admin.id, division_id=division.id, is_active=True))
    db.commit()
    return division


def _stations(world, who, user, *divs):
    return world.client.put(f"{API}/users/{user.id}/divisions", headers=world.h(who),
                            json={"division_ids": [str(d.id) for d in divs]})


def test_admin_assigns_a_manager_further_stations_and_access_follows(world, db, c):
    mgr = world.manager
    assert world.client.get(f"{API}/users", headers=world.h("manager"), params={"division_id": str(c.id)}).status_code == 403
    r = _stations(world, "admin", mgr, world.a, c)
    assert r.status_code == 200, r.text
    assert r.json()["division_ids"] == [str(world.a.id), str(c.id)]
    # Takes effect on the next request: /auth/me lists the station, and its user list opens.
    me = world.client.get(f"{API}/auth/me", headers=world.h("manager")).json()
    assert str(c.id) in me["divisions"] and "users.manage" in me["divisions"][str(c.id)]
    listed = world.client.get(f"{API}/users", headers=world.h("admin"), params={"division_id": str(c.id)}).json()
    assert mgr.id.hex in {u["id"].replace("-", "") for u in listed["items"]}  # listed as assigned to C
    row = db.scalar(select(AuditLog).where(AuditLog.action == "user.divisions.update", AuditLog.entity_id == str(mgr.id)))
    assert row is not None and row.changes["to"] == [str(c.id)]
    # Removal is immediate on the server; the row stays, inactive.
    assert _stations(world, "admin", mgr, world.a).status_code == 200
    assert world.client.get(f"{API}/users", headers=world.h("manager"), params={"division_id": str(c.id)}).status_code == 403
    db.rollback()
    assert db.scalar(select(UserDivision).where(UserDivision.user_id == mgr.id)).is_active is False


def test_assignment_rules(world, db, c):
    # Another office's station is refused.
    r = _stations(world, "admin", world.manager, world.a, world.b)
    assert r.status_code == 422 and r.json()["error"]["code"] == "cross_office"
    # A Manager cannot hand out a station they do not hold...
    r = _stations(world, "manager", world.sup, world.a, c)
    assert r.status_code == 403
    # ...and can once they hold it.
    assert _stations(world, "admin", world.manager, world.a, c).status_code == 200
    assert _stations(world, "manager", world.sup, world.a, c).status_code == 200
    # Nobody manages people above their own role through this either.
    assert _stations(world, "manager", world.admin, world.a, c).status_code == 403
    # The home station is always kept, even when left out.
    r = _stations(world, "admin", world.sup, c)
    assert r.status_code == 200 and r.json()["division_ids"] == [str(world.a.id), str(c.id)]


def test_create_user_with_several_stations(world, c):
    body = dict(emp_id="AAA-DM1", name="Division Boss", role_id=7, division_id=str(world.a.id),
                division_ids=[str(world.a.id), str(c.id)])
    r = world.client.post(f"{API}/users", headers=world.h("admin"), json=body)
    assert r.status_code == 201, r.text
    assert r.json()["division_ids"] == [str(world.a.id), str(c.id)]


def test_division_manager_role_hierarchy(world, db, c):
    dm = make_user(db, world.a, RoleId.DIVISION_MANAGER, "dm")
    db.add(UserDivision(user_id=dm.id, division_id=c.id, is_active=True))
    db.commit()
    h = auth(dm)
    # Runs Managers and below, in every station they hold.
    r = world.client.post(f"{API}/users", headers=h, json=dict(emp_id="CCC-M1", name="Station Manager", role_id=3,
                                                              division_id=str(c.id)))
    assert r.status_code == 201, r.text
    r = world.client.post(f"{API}/users", headers=h, json=dict(emp_id="CCC-A1", name="Not Allowed", role_id=2,
                                                              division_id=str(c.id)))
    assert r.status_code == 403
    # An Admin may create Division Managers; a Manager may not.
    r = world.client.post(f"{API}/users", headers=world.h("manager"), json=dict(
        emp_id="AAA-DM2", name="Too High", role_id=7, division_id=str(world.a.id)))
    assert r.status_code == 403
    roles = world.client.get(f"{API}/roles", headers=world.h("admin")).json()
    assert any(r["id"] == 7 and r["name"] == "Division Manager" for r in roles)


def test_assigned_staff_join_journeys_and_open_work_blocks_removal(world, db, c):
    ehk = make_user(db, c, RoleId.SUPERVISOR, "ehk")  # home C
    world.users["ehk"] = ehk
    with pytest.raises(AssertionError):  # not of station A yet
        world.create_journey(supervisor_id=str(ehk.id), journey_date=today_ist() + timedelta(days=3))
    assert _stations(world, "admin", ehk, c, world.a).status_code == 200
    world.create_journey(supervisor_id=str(ehk.id), journey_date=today_ist() + timedelta(days=3))
    r = _stations(world, "admin", ehk, c)
    assert r.status_code == 422 and r.json()["error"]["code"] == "division_has_open_work"
