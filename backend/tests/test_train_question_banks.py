"""A train's own question bank (Train Master, migration 0067): asked on its journeys before the station's bank, and
kept apart from the station flow -- station assignment, activation and the Question Banks page never touch it."""
import uuid

from app.models import PassengerFeedback, QuestionBank
from app.services.feedback import active_bank
from tests.factories import now_iso

API = "/api/v1/feedback"


def _bank(name="Vande Bharat", audience="passenger", texts=("Automatic doors", "Vacuum toilets")):
    return dict(audience=audience, name=name, option_labels=["Poor", "Average", "Good", "Very Good", "Excellent"],
                questions=[dict(text_en=t) for t in texts])


def _asked(world, journey, coach="B1", audience="passenger"):
    r = world.client.get(f"{API}/questions?journey_id={journey['id']}&coach_code={coach}&audience={audience}",
                         headers=world.h("sup"))
    assert r.status_code == 200, r.text
    return [q["text_en"] for q in r.json()]


def _put(world, train, body, who="admin", audience="passenger"):
    return world.client.put(f"/api/v1/trains/{train['id']}/question-banks/{audience}", headers=world.h(who), json=body)


def test_train_bank_is_asked_on_its_journeys_only(world):
    other = world.create_journey(train=world.create_train(train_no="12002"))
    station = ["Toilet cleaning", "Bedroll quality", "Staff behaviour"]
    assert _asked(world, world.journey) == station

    r = _put(world, world.train, _bank())
    assert r.status_code == 200, r.text
    own = r.json()
    assert own["train_id"] == world.train["id"] and own["division_id"] == str(world.a.id) and own["is_active"]
    assert _asked(world, world.journey) == ["Automatic doors", "Vacuum toilets"]
    assert _asked(world, other) == station  # another train of the same station keeps the station's bank
    # the railway audience: the station's railway bank still comes first (no railway bank of the train's own)
    assert _asked(world, world.journey, audience="railway") == station

    got = world.client.get(f"/api/v1/trains/{world.train['id']}/question-banks", headers=world.h("admin")).json()
    assert [b["id"] for b in got] == [own["id"]]
    listed = world.client.get(f"{API}/question-banks?division_id={world.a.id}", headers=world.h("admin")).json()
    assert own["id"] not in {b["id"] for b in listed}  # not on the Question Banks page
    everything = world.client.get(f"{API}/question-banks?all=true", headers=world.h("sa")).json()
    assert own["id"] not in {b["id"] for b in everything}
    with_trains = world.client.get(f"{API}/question-banks?division_id={world.a.id}&trains=true", headers=world.h("sup")).json()
    assert own["id"] in {b["id"] for b in with_trains}  # the feedback screens can still show its answers


def test_feedback_records_the_train_bank(world, fakes):
    own = _put(world, world.train, _bank()).json()
    body = dict(id=str(uuid.uuid4()), journey_id=world.journey["id"], coach_code="B1", journey_day=1, passenger_name="Asha",
                mobile="9123456789", pnr="1234567890", seat_no="12", device_timestamp=now_iso(),
                latitude=23.1, longitude=79.9)
    r = world.client.post(f"{API}/passenger", headers=world.h("sup"), json=body)
    assert r.status_code == 201, r.text
    assert str(world.db.get(PassengerFeedback, uuid.UUID(r.json()["id"])).bank_id) == own["id"]


def test_station_changes_do_not_touch_a_train_bank(world):
    own = _put(world, world.train, _bank()).json()
    new = world.client.post(f"{API}/question-banks", headers=world.h("admin"), json=dict(
        division_id=str(world.a.id), audience="passenger", name="Station v2", scale_min=1, scale_max=5,
        questions=[dict(text_en="Platform cleaning")])).json()
    assert world.client.post(f"{API}/question-banks/{new['id']}/activate", headers=world.h("admin")).status_code == 200
    assert world.client.post(f"{API}/question-banks/{new['id']}/assign", headers=world.h("sa"),
                             json={"division_ids": [str(world.a.id)]}).status_code == 200
    assert world.client.post(f"{API}/question-banks/{new['id']}/assign", headers=world.h("sa"),
                             json={"all_stations": True}).status_code == 200
    world.db.expire_all()
    assert world.db.get(QuestionBank, uuid.UUID(own["id"])).is_active
    assert _asked(world, world.journey) == ["Automatic doors", "Vacuum toilets"]
    # the station endpoints refuse a train's own bank: it is changed in Train Master only
    for call in (lambda u: world.client.post(f"{u}/activate", headers=world.h("admin")),
                 lambda u: world.client.post(f"{u}/deactivate", headers=world.h("admin")),
                 lambda u: world.client.post(f"{u}/assign", headers=world.h("sa"), json={"all_stations": True}),
                 lambda u: world.client.delete(u, headers=world.h("admin")),
                 lambda u: world.client.put(u, headers=world.h("admin"), json={**_bank(), "division_id": str(world.a.id)})):
        r = call(f"{API}/question-banks/{own['id']}")
        assert r.status_code == 404 and r.json()["error"]["code"] == "train_bank", r.text


def test_edit_and_remove_a_train_bank(world):
    own = _put(world, world.train, _bank()).json()
    q1, q2 = own["questions"]
    r = _put(world, world.train, dict(audience="passenger", name="VB v2", option_labels=own["option_labels"],
                                      questions=[dict(id=q2["id"], text_en="Vacuum toilets"), dict(text_en="Seat-back screens")]))
    assert r.status_code == 200, r.text
    assert r.json()["id"] == own["id"] and [q["text_en"] for q in r.json()["questions"]] == ["Vacuum toilets", "Seat-back screens"]
    assert r.json()["questions"][0]["id"] == q2["id"]  # kept, with any answers it has

    assert world.client.delete(f"/api/v1/trains/{world.train['id']}/question-banks/passenger", headers=world.h("admin")).status_code == 204
    assert _asked(world, world.journey) == ["Toilet cleaning", "Bedroll quality", "Staff behaviour"]
    assert world.client.get(f"/api/v1/trains/{world.train['id']}/question-banks", headers=world.h("admin")).json() == []
    world.db.expire_all()
    assert world.db.get(QuestionBank, uuid.UUID(own["id"])).is_active is False  # kept for the feedback given, switched off
    again = world.client.delete(f"/api/v1/trains/{world.train['id']}/question-banks/passenger", headers=world.h("admin"))
    assert again.status_code == 404
    # given one again: a new bank
    assert _put(world, world.train, _bank(name="VB v3")).json()["id"] != own["id"]


def test_train_bank_rights_and_audience(world):
    assert _put(world, world.train, _bank(), who="jan").status_code == 403
    assert _put(world, world.train, _bank(audience="railway")).json()["error"]["code"] == "audience_mismatch"
    r = _put(world, world.train, _bank(audience="railway", texts=("Coach attendant present",)), audience="railway")
    assert r.status_code == 200, r.text
    assert _asked(world, world.journey, audience="railway") == ["Coach attendant present"]
    assert _asked(world, world.journey) == ["Toilet cleaning", "Bedroll quality", "Staff behaviour"]  # passenger: station's


def test_lookup_order_train_then_return_train_then_station(world):
    other = world.create_train(train_no="12002")
    own = _put(world, other, _bank()).json()
    a = world.a.id
    # the journey's train has none, its return train has one: the return train's bank
    assert str(active_bank(world.db, a, "passenger", (uuid.UUID(world.train["id"]), uuid.UUID(other["id"]))).id) == own["id"]
    assert str(active_bank(world.db, a, "passenger", (uuid.UUID(world.train["id"]), None)).id) == world.passenger_bank["id"]
    assert str(active_bank(world.db, a, "passenger").id) == world.passenger_bank["id"]
