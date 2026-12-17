"""Multi-station users (user_divisions) and the Division Manager role."""

from datetime import timedelta

import pytest
from sqlalchemy import select

from app.models import AuditLog, Client, FaceEnrollment, RoleId, UserDivision
from app.timeutil import today_ist, utcnow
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


def test_only_a_division_manager_works_at_stations_of_several_offices(world, db):
    dm = make_user(db, world.a, RoleId.DIVISION_MANAGER, "dm")
    r = _stations(world, "sa", dm, world.a, world.b)
    assert r.status_code == 200, r.text
    assert set(r.json()["division_ids"]) == {str(world.a.id), str(world.b.id)}
    me = world.client.get(f"{API}/auth/me", headers=auth(dm)).json()
    assert str(world.b.id) in me["divisions"]
    # Made a Manager, they keep only their home office's stations.
    r = world.client.patch(f"{API}/users/{dm.id}", headers=world.h("sa"), json={"role_id": int(RoleId.MANAGER)})
    assert r.status_code == 200, r.text
    assert r.json()["division_ids"] == [str(world.a.id)]
    # A new Division Manager can be created with both offices at once.
    r = world.client.post(f"{API}/users", headers=world.h("sa"), json=dict(
        emp_id="DM-2", name="Second DM", role_id=int(RoleId.DIVISION_MANAGER), division_id=str(world.a.id),
        division_ids=[str(world.a.id), str(world.b.id)]))
    assert r.status_code == 201, r.text
    assert set(r.json()["division_ids"]) == {str(world.a.id), str(world.b.id)}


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


# ---- moving several at once (POST /users/move) ---------------------------------------------------------------


def _move(world, who, users, home, *others, **kw):
    return world.client.post(f"{API}/users/move", headers=world.h(who), json={
        "user_ids": [str(u.id) for u in users], "home_division_id": str(home.id), "division_ids": [str(d.id) for d in others], **kw})


def _where(world, db, user):
    db.rollback()  # a new snapshot: what the server committed
    db.expire_all()
    return user.division_id, set(user.division_ids)


def test_move_several_users_to_another_office_replaces_their_stations(world, db, c):
    one, two = make_user(db, world.a, RoleId.JANITOR, "one"), make_user(db, c, RoleId.SUPERVISOR, "two")
    assert _stations(world, "admin", one, world.a, c).status_code == 200
    r = _move(world, "sa", [one, two], world.b)
    assert r.status_code == 200, r.text
    assert r.json() == {"moved": 2}
    for u in (one, two):
        assert _where(world, db, u) == (world.b.id, {world.b.id})
        assert db.scalar(select(AuditLog).where(AuditLog.action == "user.update", AuditLog.entity_id == str(u.id))) is not None
    # Again: nothing left to change.
    assert _move(world, "sa", [one, two], world.b).json() == {"moved": 0}


def test_move_several_users_to_several_stations(world, db, c):
    one, two = make_user(db, world.a, RoleId.JANITOR, "one"), make_user(db, world.a, RoleId.MANAGER, "two")
    assert _move(world, "admin", [one, two], c, world.a).json() == {"moved": 2}
    for u in (one, two):
        assert _where(world, db, u) == (c.id, {c.id, world.a.id})


def test_move_refuses_what_a_single_move_refuses(world, db, c):
    one = make_user(db, world.a, RoleId.JANITOR, "one")
    start = (world.a.id, {world.a.id})
    r = _move(world, "sa", [one], world.a, world.b)  # stations of two offices
    assert r.status_code == 422 and r.json()["error"]["code"] == "cross_office"
    assert _move(world, "admin", [one], world.b).status_code == 403  # another office's station
    assert _move(world, "manager", [one], c).status_code == 403  # a station the Manager does not hold
    assert _move(world, "sup", [one], world.a).status_code == 403
    # One who may not be managed stops the rest, and is named.
    r = _move(world, "admin", [one, world.sa], c)
    assert r.status_code == 422 and r.json()["error"]["code"] == "users_not_moved"
    assert [p["user_id"] for p in r.json()["error"]["details"]["problems"]] == [str(world.sa.id)]
    assert _where(world, db, one) == start
    one.status = "deleted"
    db.commit()
    assert _move(world, "admin", [one], c).status_code == 404


def test_move_names_users_with_open_journeys_unless_allowed(world, db, c):
    free, ehk = make_user(db, world.a, RoleId.JANITOR, "free"), make_user(db, world.a, RoleId.SUPERVISOR, "ehk")
    world.create_journey(supervisor_id=str(ehk.id), journey_date=today_ist() + timedelta(days=3))
    r = _move(world, "admin", [free, ehk], c)
    assert r.status_code == 422, r.text
    problem, = r.json()["error"]["details"]["problems"]
    assert problem["user_id"] == str(ehk.id) and problem["code"] == "open_work" and "1 at" in problem["message"]
    assert _where(world, db, free) == (world.a.id, {world.a.id})  # nobody moved
    # Keeping that station as well leaves nothing behind.
    assert _move(world, "admin", [free, ehk], c, world.a).json() == {"moved": 2}
    assert _move(world, "admin", [free, ehk], c, allow_open_work=True).json() == {"moved": 2}
    assert _where(world, db, ehk) == (c.id, {c.id})


@pytest.mark.parametrize("bulk", [True, False])
def test_a_registered_face_follows_the_move(world, db, c, bulk):
    one = make_user(db, world.a, RoleId.JANITOR, "one")
    db.add(FaceEnrollment(user_id=one.id, division_id=world.a.id, model="m", descriptors=[[0.0] * 128],
                          consent_at=utcnow(), consent_recorded_by_id=world.admin.id))
    db.commit()
    r = _move(world, "admin", [one], c) if bulk else world.client.patch(
        f"{API}/users/{one.id}", headers=world.h("admin"), json={"division_id": str(c.id)})
    assert r.status_code == 200, r.text
    db.rollback()  # a new snapshot: what the server committed
    db.expire_all()
    assert db.get(FaceEnrollment, one.id).division_id == c.id
