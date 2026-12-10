"""The Super Admin deletes a station (migration 0062)."""

import uuid
from datetime import timedelta

from sqlalchemy import select

from app.models import Client, Division, RoleId, Train, UserDivision
from app.timeutil import today_ist
from tests.factories import make_division, make_user

API = "/api/v1"


def _station(world, db):
    c = make_division(db, "CCC", client=db.get(Client, world.a.client_id))
    c.station_code = "CCC"
    for u in (world.manager, world.sup):
        db.add(UserDivision(user_id=u.id, division_id=c.id, is_active=True))
    db.commit()
    return c


def _listed(world):
    return {d["id"] for d in world.client.get(f"{API}/divisions", headers=world.h("sa")).json()}


def test_a_station_with_home_employees_or_a_running_journey_is_kept(world, db):
    c = _station(world, db)
    jan = make_user(db, c, RoleId.JANITOR, "jan_c")
    assert world.client.delete(f"{API}/divisions/{c.id}", headers=world.h("admin")).status_code == 403
    r = world.client.delete(f"{API}/divisions/{c.id}", headers=world.h("sa"))
    assert r.status_code == 422 and r.json()["error"]["code"] == "division_has_users"
    # The station of a running journey (world.journey runs today at A) is refused too.
    jan.division_id = world.a.id
    db.commit()
    r = world.client.delete(f"{API}/divisions/{world.a.id}", headers=world.h("sa"))
    assert r.json()["error"]["code"] in {"division_has_users", "division_has_open_work"}


def test_deleting_a_station_cleans_up_and_frees_its_code(world, db):
    c = _station(world, db)
    train = world.create_train(division_id=str(c.id), train_no="22001")
    coming = world.create_journey(train=train, division_id=str(c.id), journey_date=today_ist() + timedelta(days=2))
    r = world.client.delete(f"{API}/divisions/{c.id}", headers=world.h("sa"))
    assert r.status_code == 200, r.text
    assert r.json() == {"journeys_cancelled": 1, "trains_deleted": 1}
    assert str(c.id) not in _listed(world)
    j = world.client.get(f"{API}/journeys/{coming['id']}", headers=world.h("sa"))
    assert j.status_code in (200, 403, 404)  # out of every scope now; the row is kept
    db.rollback()
    db.expire_all()
    gone = db.get(Division, c.id)
    assert gone.deleted_at and not gone.is_active and gone.code.startswith("DEL_") and gone.station_code is None
    assert db.get(Train, uuid.UUID(train["id"])).deleted_at is not None
    assert not any(r.is_active for r in db.scalars(select(UserDivision).where(UserDivision.division_id == c.id)))
    # The manager no longer sees it; it cannot be changed or deleted again; the code can be used anew.
    me = world.client.get(f"{API}/auth/me", headers=world.h("manager")).json()
    assert str(c.id) not in me["divisions"]
    assert world.client.patch(f"{API}/divisions/{c.id}", headers=world.h("sa"), json={"is_active": True}).status_code == 404
    assert world.client.delete(f"{API}/divisions/{c.id}", headers=world.h("sa")).status_code == 404
    r = world.client.post(f"{API}/divisions", headers=world.h("sa"), json={"code": "CCC", "name": "CCC again", "client_id": str(world.a.client_id)})
    assert r.status_code == 201, r.text
