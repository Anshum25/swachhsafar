import uuid

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from app.timeutil import today_ist
from tests.factories import PDF, now_iso, upload

API = "/api/v1"


@pytest.fixture
def masters(world):
    c, h = world.client, world.h("admin")
    dep = c.post(f"{API}/complaints/departments", headers=h, json={"division_id": str(world.a.id), "name": "Electrical"}).json()
    main = c.post(f"{API}/complaints/categories", headers=h, json={"division_id": str(world.a.id), "name": "Coach", "sla_hours": 48}).json()
    sub = c.post(f"{API}/complaints/categories", headers=h, json={"division_id": str(world.a.id), "name": "Fan not working",
                                                                  "parent_id": main["id"], "sla_hours": 6,
                                                                  "default_department_id": dep["id"]}).json()
    return dep, main, sub


def complain(world, main, sub=None, by="sup", **extra):
    body = dict(id=str(uuid.uuid4()), division_id=str(world.a.id), journey_id=world.journey["id"], coach_code="B1",
                category_id=main["id"], subcategory_id=sub and sub["id"], description="Fan in bay 3 not working",
                latitude=23.1, longitude=79.9, device_timestamp=now_iso(), **extra)
    return world.client.post(f"{API}/complaints", headers=world.h(by), json=body)


def test_create_with_sla_number_and_attachments(world, masters):
    dep, main, sub = masters
    files = [upload(world.client, world.sup, world.a.id, "complaint_attachment"),
             upload(world.client, world.sup, world.a.id, "complaint_attachment", data=PDF, content_type="application/pdf")]
    r = complain(world, main, sub, attachment_ids=files)
    assert r.status_code == 201, r.text
    c = r.json()
    year = today_ist().year
    assert c["complaint_no"] == f"AAA-{year}-000001"
    assert (c["sla_hours"], c["department_id"], c["coach_class"], c["status"]) == (6, dep["id"], "AC", "created")
    assert sorted(c["attachment_ids"]) == sorted(files)
    assert [h["to_status"] for h in c["history"]] == ["created"]
    assert complain(world, main, sub).json()["complaint_no"] == f"AAA-{year}-000002"


def test_subcategory_required_and_must_match(world, masters):
    _, main, sub = masters
    other = world.client.post(f"{API}/complaints/categories", headers=world.h("admin"),
                              json={"division_id": str(world.a.id), "name": "Water"}).json()
    assert complain(world, main).json()["error"]["code"] == "subcategory_required"
    assert complain(world, other, sub).json()["error"]["code"] == "invalid_category"
    r = complain(world, other)
    assert r.status_code == 201 and r.json()["sla_hours"] == 72  # policy default


def test_transitions_and_history(world, masters):
    _, main, sub = masters
    cid = complain(world, main, sub).json()["id"]
    url = f"{API}/complaints/{cid}/transition"
    assert world.client.post(url, headers=world.h("sup"), json={"to_status": "in_process"}).status_code == 403
    assert world.client.post(url, headers=world.h("manager"), json={"to_status": "in_process"}).status_code == 200
    r = world.client.post(url, headers=world.h("manager"), json={"to_status": "forwarded", "forward_to_user_id": str(world.jan.id)})
    assert r.status_code == 422  # janitors cannot handle complaints
    r = world.client.post(url, headers=world.h("manager"), json={"to_status": "forwarded", "forward_to_user_id": str(world.admin.id)})
    assert r.status_code == 200 and r.json()["assigned_to_id"] == str(world.admin.id)
    assert world.client.post(url, headers=world.h("admin"), json={"to_status": "completed"}).status_code == 422
    r = world.client.post(url, headers=world.h("admin"), json={"to_status": "completed", "remarks": "Fan replaced"})
    body = r.json()
    assert body["status"] == "completed" and body["closed_at"] and body["resolution_remarks"] == "Fan replaced"
    assert [h["to_status"] for h in body["history"]] == ["created", "in_process", "forwarded", "completed"]
    r = world.client.post(url, headers=world.h("admin"), json={"to_status": "in_process"})
    assert r.status_code == 422 and r.json()["error"]["code"] == "invalid_transition"


def test_complaint_history_is_append_only(world, masters, db):
    _, main, sub = masters
    complain(world, main, sub)
    with pytest.raises(DBAPIError):
        db.execute(text("UPDATE complaint_history SET remarks = 'tampered'"))
    db.rollback()


def test_complaint_visibility(world, masters):
    _, main, sub = masters
    cid = complain(world, main, sub).json()["id"]
    assert world.client.get(f"{API}/complaints/{cid}", headers=world.h("manager_b")).status_code == 404
    assert world.client.get(f"{API}/complaints?overdue=false", headers=world.h("manager")).json()["total"] == 1


# ---- inventory ---------------------------------------------------------------------------------------------


@pytest.fixture
def item(world):
    r = world.client.post(f"{API}/inventory/items", headers=world.h("admin"),
                          json={"division_id": str(world.a.id), "name": "Phenyl", "unit": "ltr", "ideal_qty": 5})
    assert r.status_code == 201
    return r.json()


def txn(world, item, kind, qty, coach="B1", by="sup", **extra):
    return world.client.post(f"{API}/inventory/transactions", headers=world.h(by), json=dict(
        id=str(uuid.uuid4()), journey_id=world.journey["id"], item_id=item["id"], coach_code=coach, txn_type=kind, quantity=qty, **extra))


def test_issue_return_and_balance(world, item):
    assert txn(world, item, "issue", 4).status_code == 201
    assert txn(world, item, "issue", 1.5).status_code == 201
    assert txn(world, item, "return", 2).status_code == 201
    r = txn(world, item, "return", 4)
    assert r.status_code == 422 and r.json()["error"]["details"]["outstanding"] == 3.5
    r = txn(world, item, "return", 1, coach="S1")
    assert r.status_code == 422  # nothing issued to S1
    bal = world.client.get(f"{API}/inventory/journeys/{world.journey['id']}/balance", headers=world.h("manager")).json()
    assert bal == [dict(item_id=item["id"], item_name="Phenyl", unit="ltr", ideal_qty=5.0, coach_code="B1", recipient_id=None,
                        issued=5.5, returned=2.0, consumed=3.5)]
    ledger = world.client.get(f"{API}/inventory/journeys/{world.journey['id']}/transactions", headers=world.h("manager")).json()
    assert [t["txn_type"] for t in ledger["items"]] == ["issue", "issue", "return"]


def test_issue_only_to_ac_coaches(world, item):
    """Inventory is issued to AC coaches only: a non-AC coach (S1) or the whole journey is refused."""
    for coach in ("S1", None):
        r = txn(world, item, "issue", 1, coach=coach)
        assert r.status_code == 422 and r.json()["error"]["code"] == "ac_coach_only"
    assert txn(world, item, "issue", 1, coach="B1").status_code == 201


def test_issue_to_a_janitor(world, item):
    """Stock can go to a janitor on the journey; they can only hand back what was issued to them."""
    jan = str(world.users["jan"].id)
    assert txn(world, item, "issue", 3, coach=None, recipient_id=jan).status_code == 201
    assert txn(world, item, "issue", 2, coach="B1").status_code == 201
    r = txn(world, item, "return", 4, coach=None, recipient_id=jan)
    assert r.status_code == 422 and r.json()["error"]["details"]["outstanding"] == 3.0
    assert txn(world, item, "return", 1, coach=None, recipient_id=jan).status_code == 201
    # Someone who is not on the journey's staff cannot be given stock.
    r = txn(world, item, "issue", 1, coach=None, recipient_id=str(world.users["manager"].id))
    assert r.status_code == 422 and r.json()["error"]["code"] == "unknown_recipient"
    bal = world.client.get(f"{API}/inventory/journeys/{world.journey['id']}/balance", headers=world.h("manager")).json()
    assert [(b["coach_code"], b["recipient_id"], b["issued"], b["returned"]) for b in bal] == [(None, jan, 3.0, 1.0), ("B1", None, 2.0, 0.0)]
    ledger = world.client.get(f"{API}/inventory/journeys/{world.journey['id']}/transactions", headers=world.h("manager")).json()
    assert [t["recipient_id"] for t in ledger["items"]] == [jan, None, jan]


def test_a_transaction_without_janitor_replays_as_before(world, item):
    """A device resending a transaction recorded before janitors existed is a replay, not a conflict."""
    body = dict(id=str(uuid.uuid4()), journey_id=world.journey["id"], item_id=item["id"], coach_code="B1", txn_type="issue", quantity=2)
    first = world.client.post(f"{API}/inventory/transactions", headers=world.h("sup"), json=body)
    again = world.client.post(f"{API}/inventory/transactions", headers=world.h("sup"), json={**body, "recipient_id": None})
    assert first.status_code == 201 and again.status_code == 200


def test_ledger_is_immutable(world, item, db):
    txn(world, item, "issue", 1)
    with pytest.raises(DBAPIError):
        db.execute(text("UPDATE inventory_transactions SET quantity = 100"))
    db.rollback()
    with pytest.raises(DBAPIError):
        db.execute(text("DELETE FROM inventory_transactions"))
    db.rollback()


def test_inventory_authorization(world, item):
    assert txn(world, item, "issue", 1, by="jan").status_code == 403
    assert txn(world, item, "issue", 1, by="sup2").status_code == 404
    assert txn(world, item, "issue", 1, coach="ZZ").status_code == 422
    r = world.client.post(f"{API}/inventory/items", headers=world.h("admin"),
                          json={"division_id": str(world.a.id), "name": "Phenyl", "unit": "ltr", "ideal_qty": 5})
    assert r.status_code == 409


def test_inventory_sheet(world, item):
    """The issue / return statement: each journey with every coach (zeros included), quantities by item, the
    janitor who took or handed back stock, and narrowed by train like the other statements."""
    jan = str(world.users["jan"].id)
    assert txn(world, item, "issue", 4, recipient_id=jan).status_code == 201
    assert txn(world, item, "return", 1, recipient_id=jan).status_code == 201
    other = world.create_journey(staff=["jan2"], train=world.create_train(train_no="12002"))
    day = world.journey["journey_date"]
    q = dict(date_from=day, date_to=day, division_id=str(world.a.id))
    sheet = world.client.get(f"{API}/reports/inventory-sheet", headers=world.h("manager"), params={**q, "train_id": world.journey["train_id"]})
    assert sheet.status_code == 200, sheet.text
    body = sheet.json()
    assert [i["name"] for i in body["items"]] == ["Phenyl"]
    assert [j["journey_id"] for j in body["journeys"]] == [world.journey["id"]]
    coaches = {c["coach_code"]: c for c in body["journeys"][0]["coaches"]}
    assert coaches["B1"]["issued"] == {item["id"]: 4.0} and coaches["B1"]["returned"] == {item["id"]: 1.0}
    assert coaches["B1"]["staff"] and coaches["B1"]["staff"][0].startswith(world.users["jan"].name)
    assert all(not c["issued"] for code, c in coaches.items() if code != "B1")  # every coach listed, zeros included
    # Without a train both journeys are on it; the other train's filter leaves this journey out.
    every = world.client.get(f"{API}/reports/inventory-sheet", headers=world.h("manager"), params=q).json()
    assert {j["journey_id"] for j in every["journeys"]} >= {world.journey["id"], other["id"]}
    only = world.client.get(f"{API}/reports/inventory-sheet", headers=world.h("manager"), params={**q, "train_id": other["train_id"]}).json()
    assert [j["journey_id"] for j in only["journeys"]] == [other["id"]]
    # The summary reports take the train too.
    summary = world.client.get(f"{API}/reports/inventory", headers=world.h("manager"), params={**q, "train_id": other["train_id"]}).json()
    assert summary == []
