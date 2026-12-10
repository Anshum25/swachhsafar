"""Row-level work statements: inspection list, PSI statement, attendance summary and journey report."""

import uuid

from sqlalchemy import update

from app.models import PassengerFeedback, PassengerFeedbackStatus, Question, QuestionBank
from app.services.reports import _psi_mixed
from app.timeutil import today_ist
from tests.factories import now_iso, upload
from tests.test_feedback import ratings, verified_feedback

API = "/api/v1"


def _ok(r):
    assert r.status_code in (200, 201), r.text
    return r.json()


def test_detail_reports(world, fakes, db):
    c, H = world.client, world.h
    j = world.journey
    other = world.create_journey(staff=["jan2"], train=world.create_train(train_no="12002"))
    today = today_ist().isoformat()

    for stage in (1, 2):
        _ok(c.post(f"{API}/attendance", headers=H("sup"), json=dict(
            id=str(uuid.uuid4()), journey_id=j["id"], employee_id=str(world.users["jan"].id), stage=stage,
            device_timestamp=now_iso(), latitude=23.1, longitude=79.9,
            photo_media_id=upload(c, world.sup, world.a.id, "attendance_photo"))))
    _ok(c.post(f"{API}/inspections", headers=H("sup"), json=dict(
        id=str(uuid.uuid4()), journey_id=j["id"], coach_code="B1", day=1, round=1, phase="A", comments="Clean",
        device_timestamp=now_iso(), latitude=1, longitude=1,
        photo_media_id=upload(c, world.sup, world.a.id, "inspection_photo"))))
    fb = verified_feedback(world, fakes, pnr="1111111111", mobile="9111111111")
    _ok(c.post(f"{API}/feedback/passenger/{fb['id']}/complete", headers=H("sup"),
               json={"ratings": [{**r, "value": v} for r, v in zip(ratings(world), [5, 3])]}))

    hm = H("manager")
    q = dict(date_from=today, date_to=today, train_id=j["train_id"])

    insp = _ok(c.get(f"{API}/reports/inspection-list", headers=hm, params=q))
    assert [(i["coach_code"], i["phase"], i["comments"]) for i in insp["items"]] == [("B1", "A", "Clean")]
    assert insp["items"][0]["photo_media_id"]
    # The photo sheet has a column for each phase switched on, also without a photo in it.
    assert {k: insp["journeys"][0][k] for k in ("before_inspection_enabled", "after_inspection_enabled")} == {
        k: j[k] for k in ("before_inspection_enabled", "after_inspection_enabled")}
    # PSI needs weights, exactly like the PSI report.
    # no PSI weights set: every question counts equally, the statement is still produced
    assert c.get(f"{API}/reports/psi-statement", headers=hm, params=q).status_code == 200
    db.execute(update(Question).where(Question.bank_id == uuid.UUID(world.passenger_bank["id"])).values(psi_weight=1))
    db.commit()
    psi = _ok(c.get(f"{API}/reports/psi-statement", headers=hm, params=q))
    assert len(psi["journeys"]) == 1
    rows = {r["coach_code"]: r for r in psi["journeys"][0]["coaches"]}
    rated = [r for r in rows.values() if r["average"] is not None]
    # 5 and 3 on a 1-5 scale: 75 on its journey day, averaged over all the journey's days.
    days = j["operational_days"]
    assert psi["days"] == psi["directions"] == [str(d) for d in range(1, days + 1)]
    assert len(rated) == 1 and rated[0]["average"] == round(75 / days, 2)
    assert rated[0]["psi"] == {d: (75 if d == str(fb["journey_day"]) else None) for d in psi["days"]}

    # A second question bank in use in the division (a bank replaced mid-period) must not stop the PSI
    # reports: each form is scored with its own bank, so the figures above stay as they were.
    psi_report = _ok(c.get(f"{API}/reports/psi", headers=hm, params=dict(date_from=today, date_to=today)))
    old = db.get(PassengerFeedback, uuid.UUID(fb["id"]))
    bank2 = QuestionBank(division_id=old.division_id, audience="passenger", name="Replacement", scale_min=1, scale_max=5)
    db.add(bank2)
    db.flush()
    cols = {k: getattr(old, k) for k in PassengerFeedback.__table__.columns.keys()
            if k not in ("id", "bank_id", "status", "created_at", "updated_at", "server_timestamp", "voice_media_id")}
    db.add(PassengerFeedback(**cols, id=uuid.uuid4(), bank_id=bank2.id, status=PassengerFeedbackStatus.DRAFT))
    db.commit()
    again = _ok(c.get(f"{API}/reports/psi-statement", headers=hm, params=q))
    assert again["journeys"][0]["coaches"] == psi["journeys"][0]["coaches"]
    assert _ok(c.get(f"{API}/reports/psi", headers=hm, params=dict(date_from=today, date_to=today))) == psi_report
    assert c.get(f"{API}/reports/psi/questions", headers=hm, params=dict(date_from=today, date_to=today)).status_code == 200
    assert c.get(f"{API}/reports/feedback/passenger", headers=hm, params=dict(date_from=today, date_to=today)).status_code == 200

    att = _ok(c.get(f"{API}/reports/attendance-summary", headers=hm, params=q))
    journey = att["journeys"][0]
    jan = next(s for s in journey["staff"] if s["user_id"] == str(world.users["jan"].id))
    assert jan["slot"].startswith("G") and jan["role"] == "Janitor" and jan["stages"][:2] == [True, True] and jan["present"]
    assert next(s for s in journey["staff"] if s["slot"] == "EHK")["role"] == "EHK"  # the Supervisor stays EHK
    # present counts only staff who marked every stage
    assert journey["present"] == sum(1 for s in journey["staff"] if s["complete"]) and journey["target"] == len(journey["staff"])

    rep = _ok(c.get(f"{API}/reports/journey-report", headers=hm, params=q))
    row = rep["journeys"][0]
    assert row["attendance_done"] == 2 and row["inspections_done"] == 1 and row["feedback_done"] == 1
    assert row["attendance_expected"] == row["staff"] * len(journey["stages"])

    # Without a train every journey in the period is listed.
    allq = dict(date_from=today, date_to=today)
    ids = {r["journey_id"] for r in _ok(c.get(f"{API}/reports/journey-report", headers=hm, params=allq))["journeys"]}
    assert {j["id"], other["id"]} <= ids


def test_psi_mixed_weights_banks_by_forms():
    # 80 from 3 forms on one bank, 40 from 1 form on another: (80*3 + 40) / 4
    assert _psi_mixed([(80.0, 3), (40.0, 1)]) == 70.0
    assert _psi_mixed([(None, 5), (60.0, 2)]) == 60.0
    assert _psi_mixed([(None, 1), (50.0, 0)]) is None
