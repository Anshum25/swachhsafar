"""Deactivating and deleting a train from the Train Master (migration 0061)."""

from datetime import timedelta

from sqlalchemy import select

from app.models import AuditLog, Train
from app.timeutil import today_ist

API = "/api/v1"


def _state(world, jid):
    return world.client.get(f"{API}/journeys/{jid}", headers=world.h("manager")).json()["state"]


def _listed(world, **params):
    r = world.client.get(f"{API}/trains", headers=world.h("manager"), params={"division_id": str(world.a.id), **params})
    return {t["train_no"] for t in r.json()["items"]}


def test_deactivating_a_train_cancels_only_the_journeys_still_to_come(world):
    coming = world.create_journey(journey_date=today_ist() + timedelta(days=2))
    tid = world.train["id"]
    r = world.client.patch(f"{API}/trains/{tid}", headers=world.h("manager"), json={"is_active": False})
    assert r.status_code == 200 and r.json()["is_active"] is False
    assert _state(world, coming["id"]) == "cancelled"
    assert _state(world, world.journey["id"]) != "cancelled"  # today's journey runs on
    # No new journey for an inactive train; it stays listed, inactive, and can be activated again.
    r = world.client.post(f"{API}/journeys", headers=world.h("manager"), json=dict(
        division_id=str(world.a.id), train_id=tid, journey_date=str(today_ist() + timedelta(days=3)), supervisor_id=str(world.sup.id)))
    assert r.status_code == 422
    assert "12001" in _listed(world)
    assert world.client.patch(f"{API}/trains/{tid}", headers=world.h("manager"), json={"is_active": True}).json()["is_active"] is True


def test_a_deleted_train_leaves_the_list_keeps_its_history_and_frees_its_number(world, db):
    coming = world.create_journey(journey_date=today_ist() + timedelta(days=2))
    tid = world.train["id"]
    # Field staff cannot delete a train.
    assert world.client.delete(f"{API}/trains/{tid}", headers=world.h("sup")).status_code == 403
    r = world.client.delete(f"{API}/trains/{tid}", headers=world.h("manager"))
    assert r.status_code == 200, r.text
    assert r.json() == {"journeys_cancelled": 1}
    assert _state(world, coming["id"]) == "cancelled"
    assert _state(world, world.journey["id"]) != "cancelled"
    assert "12001" not in _listed(world)
    # Still readable (journeys name it, devices hear of it by deleted_at), no longer changeable.
    got = world.client.get(f"{API}/trains/{tid}", headers=world.h("manager")).json()
    assert got["deleted_at"] and got["is_active"] is False
    assert world.client.patch(f"{API}/trains/{tid}", headers=world.h("manager"), json={"name": "Renamed train"}).status_code == 404
    assert world.client.delete(f"{API}/trains/{tid}", headers=world.h("manager")).status_code == 404
    db.rollback()
    assert db.scalar(select(AuditLog).where(AuditLog.action == "train.delete")) is not None
    # Added again, the same train comes back with the settings given; its old journeys stay with it.
    again = world.create_train(name="Shatabdi Again", coaches=[{"code": "C1", "classification": "AC"}])
    assert again["id"] == tid and again["deleted_at"] is None and again["is_active"] is True
    assert again["name"] == "Shatabdi Again" and [c["code"] for c in again["coaches"]] == ["C1"]
    assert "12001" in _listed(world)
    db.rollback()
    assert len(db.scalars(select(Train).where(Train.train_no == "12001")).all()) == 1
