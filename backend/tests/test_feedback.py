import uuid
from datetime import timedelta

from sqlalchemy import select

from app.models import OtpChallenge, PassengerFeedback
from app.providers.external import PnrResult
from app.timeutil import today_ist, utcnow
from tests.factories import now_iso, upload

API = "/api/v1/feedback"


def start(world, pnr="1234567890", mobile="9123456789", coach="B1", by="sup", **extra):
    body = dict(id=str(uuid.uuid4()), journey_id=world.journey["id"], coach_code=coach, journey_day=1,
                passenger_name="Asha", mobile=mobile, pnr=pnr, seat_no="12", device_timestamp=now_iso(),
                latitude=23.1, longitude=79.9, **extra)
    return world.client.post(f"{API}/passenger", headers=world.h(by), json=body)


def valid_pnr(fakes, pnr="1234567890", train="12001", coaches=("B1",)):
    fakes[2].results[pnr] = PnrResult(found=True, train_number=train, train_name="Test", coach_ids=frozenset(coaches))


def ratings(world, coach_class="AC"):
    qs = world.passenger_bank["questions"]
    key = {"AC": "applies_ac", "GEN": "applies_gen"}.get(coach_class, "applies_non_ac")
    applicable = [q for q in qs if q[key]]
    return [{"question_id": q["id"], "value": 4} for q in applicable if q["required"]]


def verified_feedback(world, fakes, **kw):
    valid_pnr(fakes, kw.get("pnr", "1234567890"), coaches=(kw.get("coach", "B1"),))
    fb = start(world, **kw).json()
    world.client.post(f"{API}/passenger/{fb['id']}/verify-pnr", headers=world.h("sup"))
    world.client.post(f"{API}/passenger/{fb['id']}/send-otp", headers=world.h("sup"))
    r = world.client.post(f"{API}/passenger/{fb['id']}/verify-otp", headers=world.h("sup"), json={"code": fakes[1].last_code})
    assert r.status_code == 200, r.text
    return r.json()


def test_full_passenger_flow_never_exposes_otp(world, fakes):
    valid_pnr(fakes)
    r = start(world)
    assert r.status_code == 201, r.text
    fb = r.json()
    assert (fb["status"], fb["pnr_status"], fb["otp_status"]) == ("draft", "pending", "not_sent")
    assert fb["mobile_masked"] == "91XXXXXX89" and "mobile" not in fb

    # Mobile first (the passenger workflow's order), then the PNR: an OTP may be sent before the PNR check.
    r = world.client.post(f"{API}/passenger/{fb['id']}/send-otp", headers=world.h("sup"))
    assert r.status_code == 200
    code = fakes[1].last_code
    r = world.client.post(f"{API}/passenger/{fb['id']}/verify-pnr", headers=world.h("sup"))
    assert r.json()["pnr_status"] == "valid" and r.json()["status"] == "draft"
    assert code not in r.text and len(code) == 6
    stored = world.db.scalar(select(OtpChallenge).where(OtpChallenge.feedback_id == uuid.UUID(fb["id"])))
    assert code not in stored.code_hash and len(stored.code_hash) == 64

    r = world.client.post(f"{API}/passenger/{fb['id']}/complete", headers=world.h("sup"), json={"ratings": ratings(world)})
    assert r.status_code == 422 and r.json()["error"]["code"] == "otp_required"  # the OTP comes with the answers
    r = world.client.post(f"{API}/passenger/{fb['id']}/verify-otp", headers=world.h("sup"), json={"code": code})
    assert r.json()["status"] == "verified"

    voice = upload(world.client, world.sup, world.a.id, "feedback_voice", data=b"ID3" + bytes(300), content_type="audio/mpeg")
    r = world.client.post(f"{API}/passenger/{fb['id']}/complete", headers=world.h("sup"),
                          json={"ratings": ratings(world), "comments": "clean", "voice_media_id": voice})
    assert r.status_code == 200 and r.json()["status"] == "completed" and len(r.json()["ratings"]) == 2


def test_wrong_otp_attempts_lock(world, fakes):
    valid_pnr(fakes)
    fb = start(world).json()
    world.client.post(f"{API}/passenger/{fb['id']}/verify-pnr", headers=world.h("sup"))
    world.client.post(f"{API}/passenger/{fb['id']}/send-otp", headers=world.h("sup"))
    wrong = "000000" if fakes[1].last_code != "000000" else "111111"
    for i in range(4):
        r = world.client.post(f"{API}/passenger/{fb['id']}/verify-otp", headers=world.h("sup"), json={"code": wrong})
        assert r.json()["error"]["code"] == "otp_invalid"
        assert r.json()["error"]["details"]["attempts_remaining"] == 4 - i
    r = world.client.post(f"{API}/passenger/{fb['id']}/verify-otp", headers=world.h("sup"), json={"code": wrong})
    assert r.json()["error"]["code"] == "otp_locked"
    r = world.client.post(f"{API}/passenger/{fb['id']}/verify-otp", headers=world.h("sup"), json={"code": fakes[1].last_code})
    assert r.status_code == 422
    assert world.client.get(f"{API}/passenger/{fb['id']}", headers=world.h("sup")).json()["status"] == "void"


def test_expired_otp_and_resend_limit(world, fakes):
    valid_pnr(fakes)
    fb = start(world).json()
    world.client.post(f"{API}/passenger/{fb['id']}/verify-pnr", headers=world.h("sup"))
    world.client.post(f"{API}/passenger/{fb['id']}/send-otp", headers=world.h("sup"))
    for challenge in world.db.scalars(select(OtpChallenge)):  # expire every challenge (dialect-neutral)
        challenge.expires_at -= timedelta(hours=1)
    world.db.commit()
    r = world.client.post(f"{API}/passenger/{fb['id']}/verify-otp", headers=world.h("sup"), json={"code": fakes[1].last_code})
    assert r.json()["error"]["code"] == "otp_expired"
    assert world.client.post(f"{API}/passenger/{fb['id']}/send-otp", headers=world.h("sup")).json()["sends_remaining"] == 1
    assert world.client.post(f"{API}/passenger/{fb['id']}/send-otp", headers=world.h("sup")).status_code == 200
    r = world.client.post(f"{API}/passenger/{fb['id']}/send-otp", headers=world.h("sup"))
    assert r.json()["error"]["code"] == "otp_send_limit"
    r = world.client.post(f"{API}/passenger/{fb['id']}/verify-otp", headers=world.h("sup"), json={"code": fakes[1].last_code})
    assert r.json()["status"] == "verified"


def test_resend_to_confirmed_or_corrected_mobile(world, fakes):
    from app.models import AuditLog

    valid_pnr(fakes)
    fb = start(world).json()
    url = f"{API}/passenger/{fb['id']}/send-otp"

    def stored():  # a fresh read: the test session's open transaction would show an older snapshot
        world.db.rollback()
        return world.db.get(PassengerFeedback, uuid.UUID(fb["id"]))

    world.client.post(f"{API}/passenger/{fb['id']}/verify-pnr", headers=world.h("sup"))
    assert world.client.post(url, headers=world.h("sup")).status_code == 200  # no body: as before
    assert fakes[1].sent[-1][0] == "9123456789"

    # Confirmed unchanged: same number, nothing changed or audited.
    r = world.client.post(url, headers=world.h("sup"), json={"mobile": "9123456789"})
    assert r.status_code == 200 and r.json()["mobile_masked"] == "91XXXXXX89" and "mobile" not in r.json()
    assert world.db.scalar(select(AuditLog).where(AuditLog.action == "feedback.passenger.mobile_changed")) is None

    # Bad format, a staff number or a number already counted today on this journey: refused, record unchanged.
    assert world.client.post(url, headers=world.h("sup"), json={"mobile": "12345"}).status_code == 422
    r = world.client.post(url, headers=world.h("sup"), json={"mobile": world.jan.mobile})
    assert r.json()["error"]["code"] == "staff_mobile"
    # Counted for another collector (one collector's earlier unfinished feedback is voided when they start the next).
    valid_pnr(fakes, "7777777777")
    other = start(world, pnr="7777777777", mobile="8000000009", by="admin").json()
    for step in ("verify-pnr", "send-otp"):
        world.client.post(f"{API}/passenger/{other['id']}/{step}", headers=world.h("admin"))
    assert world.client.post(f"{API}/passenger/{other['id']}/verify-otp", headers=world.h("admin"),
                             json={"code": fakes[1].last_code}).json()["status"] == "verified"
    r = world.client.post(url, headers=world.h("sup"), json={"mobile": "8000000009"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "duplicate_mobile"

    # An SMS outage keeps the old number.
    fakes[1].down = True
    assert world.client.post(url, headers=world.h("sup"), json={"mobile": "9876543210"}).status_code == 503
    fakes[1].down = False
    assert stored().mobile == "9123456789"

    # Corrected: the code goes to the new number, which replaces the record's (and the challenge's).
    sends = len(fakes[1].sent)
    r = world.client.post(url, headers=world.h("sup"), json={"mobile": "9876543210"})
    assert r.status_code == 200 and r.json()["mobile_masked"] == "98XXXXXX10"
    assert len(fakes[1].sent) == sends + 1 and fakes[1].sent[-1][0] == "9876543210"
    assert stored().mobile == "9876543210"
    assert world.db.scalar(select(OtpChallenge).where(OtpChallenge.feedback_id == uuid.UUID(fb["id"]))).mobile == "9876543210"
    log = world.db.scalar(select(AuditLog).where(AuditLog.action == "feedback.passenger.mobile_changed"))
    assert log.changes == {"mobile_masked": ["91XXXXXX89", "98XXXXXX10"]} and "9876543210" not in str(log.changes)
    r = world.client.post(f"{API}/passenger/{fb['id']}/verify-otp", headers=world.h("sup"), json={"code": fakes[1].last_code})
    assert r.json()["status"] == "verified"


def test_resend_cooldown_keeps_the_mobile(world, fakes, monkeypatch):
    from app.config import get_settings

    valid_pnr(fakes)
    fb = start(world).json()
    url = f"{API}/passenger/{fb['id']}/send-otp"
    world.client.post(url, headers=world.h("sup"))
    monkeypatch.setattr(get_settings(), "otp_resend_cooldown_seconds", 60)  # the test env sets 0
    r = world.client.post(url, headers=world.h("sup"), json={"mobile": "9876543210"})
    assert r.json()["error"]["code"] == "otp_cooldown"
    assert world.client.get(f"{API}/passenger/{fb['id']}", headers=world.h("sup")).json()["mobile_masked"] == "91XXXXXX89"


def test_pnr_mismatch_voids_and_provider_outage_keeps_pending(world, fakes):
    valid_pnr(fakes, train="99999")
    fb = start(world).json()
    r = world.client.post(f"{API}/passenger/{fb['id']}/verify-pnr", headers=world.h("sup")).json()
    assert (r["status"], r["pnr_status"], r["void_reason"]) == ("void", "invalid", "PNR is for a different train")

    valid_pnr(fakes, pnr="5555555555", coaches=("A1",))
    fb = start(world, pnr="5555555555", mobile="9000000001").json()
    r = world.client.post(f"{API}/passenger/{fb['id']}/verify-pnr", headers=world.h("sup")).json()
    assert r["void_reason"] == "PNR coach does not match"

    fakes[2].down = True
    fb = start(world, pnr="6666666666", mobile="9000000002").json()
    r = world.client.post(f"{API}/passenger/{fb['id']}/verify-pnr", headers=world.h("sup"))
    assert r.status_code == 503 and r.json()["error"]["code"] == "pnr_unavailable"
    assert world.client.get(f"{API}/passenger/{fb['id']}", headers=world.h("sup")).json()["pnr_status"] == "pending"


def test_sms_outage_does_not_create_challenge(world, fakes):
    valid_pnr(fakes)
    fb = start(world).json()
    world.client.post(f"{API}/passenger/{fb['id']}/verify-pnr", headers=world.h("sup"))
    fakes[1].down = True
    r = world.client.post(f"{API}/passenger/{fb['id']}/send-otp", headers=world.h("sup"))
    assert r.status_code == 503
    assert world.db.scalar(select(OtpChallenge)) is None


def test_duplicate_pnr_and_mobile(world, fakes):
    verified_feedback(world, fakes)
    r = start(world, mobile="9000000003")
    assert r.status_code == 409 and r.json()["error"]["code"] == "duplicate_pnr"
    r = start(world, pnr="2222222222")
    assert r.status_code == 409 and r.json()["error"]["code"] == "duplicate_mobile"


def test_duplicate_race_caught_by_database(world, fakes):
    valid_pnr(fakes)
    # Both drafts for the same PNR, by two collectors (one collector's earlier unfinished feedback is voided
    # when they start the next, so the race is between two people).
    a, b = start(world).json(), start(world, mobile="9000000004", by="admin").json()
    for fb, by in ((a, "sup"), (b, "admin")):
        world.client.post(f"{API}/passenger/{fb['id']}/verify-pnr", headers=world.h(by))
    world.client.post(f"{API}/passenger/{a['id']}/send-otp", headers=world.h("sup"))
    world.client.post(f"{API}/passenger/{a['id']}/verify-otp", headers=world.h("sup"), json={"code": fakes[1].last_code})
    world.client.post(f"{API}/passenger/{b['id']}/send-otp", headers=world.h("admin"))
    r = world.client.post(f"{API}/passenger/{b['id']}/verify-otp", headers=world.h("admin"), json={"code": fakes[1].last_code})
    assert r.status_code == 409 and r.json()["error"]["code"] == "duplicate_feedback"


def test_staff_mobile_rejected_and_pnr_required(world, fakes):
    r = start(world, mobile=world.jan.mobile)
    assert r.status_code == 422 and r.json()["error"]["code"] == "staff_mobile"
    r = start(world, pnr=None)
    assert r.status_code == 422 and r.json()["error"]["code"] == "pnr_required"


def test_general_coach_asks_seat_not_pnr(world, fakes):
    """A general (unreserved) coach has no PNR: the seat number is required, a PNR is ignored, and the PNR
    check is not required even where the division requires PNRs (reserved coaches still need one)."""
    train = world.create_train(train_no="12003", coaches=[
        {"code": "B1", "classification": "AC"}, {"code": "GEN1", "classification": "GEN"}])
    journey = world.create_journey(train=train)

    def post(coach, pnr, seat, ticket=None):
        body = dict(id=str(uuid.uuid4()), journey_id=journey["id"], coach_code=coach, journey_day=1, passenger_name="Asha",
                    mobile="9123456789", pnr=pnr, seat_no=seat, ticket_no=ticket, device_timestamp=now_iso(),
                    latitude=23.1, longitude=79.9)
        return world.client.post(f"{API}/passenger", headers=world.h("sup"), json=body)

    r = post("GEN1", None, "42")
    assert r.status_code == 422 and r.json()["error"]["code"] == "ticket_required"
    r = post("GEN1", None, None, "X1234")
    assert r.status_code == 422 and r.json()["error"]["code"] == "seat_required"
    r = post("GEN1", "1234567890", "42", " UTS-ab12 ")  # any text: the ticket number is not checked
    assert r.status_code == 201, r.text
    assert r.json()["pnr"] is None and r.json()["seat_no"] == "42" and r.json()["pnr_status"] == "not_required"
    assert r.json()["ticket_no"] == "UTS-ab12"
    r = post("B1", None, "12", "X1234")
    assert r.status_code == 422 and r.json()["error"]["code"] == "pnr_required"


def test_only_collector_continues(world, fakes):
    valid_pnr(fakes)
    fb = start(world).json()
    r = world.client.post(f"{API}/passenger/{fb['id']}/verify-pnr", headers=world.h("manager"))
    assert r.status_code == 403 and r.json()["error"]["code"] == "not_collector"
    assert world.client.get(f"{API}/passenger/{fb['id']}", headers=world.h("manager_b")).status_code == 404


def test_rating_validation(world, fakes):
    fb = verified_feedback(world, fakes, coach="S1", pnr="1234567890")  # Non-AC: bedroll question does not apply
    bedroll = next(q for q in world.passenger_bank["questions"] if q["text_en"] == "Bedroll quality")
    url = f"{API}/passenger/{fb['id']}/complete"
    r = world.client.post(url, headers=world.h("sup"), json={"ratings": ratings(world, "NON_AC") + [{"question_id": bedroll["id"], "value": 3}]})
    assert r.json()["error"]["code"] == "invalid_question"
    r = world.client.post(url, headers=world.h("sup"), json={"ratings": [{**ratings(world, "NON_AC")[0], "value": 9}]})
    assert r.json()["error"]["code"] == "rating_range"
    optional_only = [{"question_id": world.passenger_bank["questions"][2]["id"], "value": 3}]
    r = world.client.post(url, headers=world.h("sup"), json={"ratings": optional_only})
    assert r.json()["error"]["code"] == "missing_rating"
    assert world.client.post(url, headers=world.h("sup"), json={"ratings": ratings(world, "NON_AC")}).status_code == 200


def test_policy_without_pnr_or_otp(world, fakes):
    world.client.put(f"/api/v1/divisions/{world.a.id}/policy", headers=world.h("admin"),
                     json={"passenger_pnr_required": False, "passenger_otp_required": False})
    fb = start(world, pnr=None).json()
    assert (fb["status"], fb["pnr_status"], fb["otp_status"]) == ("verified", "not_required", "not_required")


def test_railway_feedback_limit(world):
    def railway(rid):
        qs = world.railway_bank["questions"]
        return world.client.post(f"{API}/railway", headers=world.h("sup"), json=dict(
            id=str(uuid.uuid4()), journey_id=world.journey["id"], railway_employee_id=rid, official_name="Insp. Rao",
            journey_day=1, device_timestamp=now_iso(), latitude=23.1, longitude=79.9,
            ratings=[{"question_id": q["id"], "value": 5} for q in qs if q["required"]]))
    assert railway("R1").status_code == 201
    assert railway("R2").status_code == 201
    r = railway("R3")
    assert r.status_code == 409 and r.json()["error"]["code"] == "railway_feedback_limit"




def test_railway_feedback_report_sheet(world):
    """The Railway feedback report: coach by feedback (D1 up, D2 down) like the passenger sheet, with the official and PSI;
    feedback without a coach is listed under "—" and rejected feedback is left out."""
    qs = [q for q in world.railway_bank["questions"] if q["required"]]

    def railway(rid, coach=None):
        r = world.client.post(f"{API}/railway", headers=world.h("sup"), json=dict(
            id=str(uuid.uuid4()), journey_id=world.journey["id"], railway_employee_id=rid, official_name="Insp. Rao",
            designation="CTI", coach_code=coach, journey_day=1, device_timestamp=now_iso(), latitude=23.1, longitude=79.9,
            comments="Clean", ratings=[{"question_id": q["id"], "value": 5} for q in qs]))
        assert r.status_code == 201, r.text
        return r.json()

    railway("R1", "B1")
    second = railway("R2")
    period = {"date_from": (today_ist() - timedelta(days=7)).isoformat(), "date_to": today_ist().isoformat()}
    get = lambda: world.client.get("/api/v1/reports/railway-feedback-sheets", params=period,  # noqa: E731
                                   headers=world.h("manager")).json()
    [sheet] = get()
    assert sheet["journey_id"] == world.journey["id"] and sheet["responses"] == 2 and sheet["psi"] == 100.0
    b1 = next(r for r in sheet["rows"] if r["coach_code"] == "B1")
    [entry] = b1["days"]["1"]
    assert (entry["official_name"], entry["railway_employee_id"], entry["designation"]) == ("Insp. Rao", "R1", "CTI")
    assert next(r for r in sheet["rows"] if r["coach_code"] == "—")["responses"] == 1
    world.client.post(f"{API}/railway/{second['id']}/review", headers=world.h("manager"), json={"status": "rejected"})
    assert get()[0]["responses"] == 1


def test_railway_feedback_taken_by_mistake_is_voided_and_its_place_opens(world):
    """Whoever may void feedback voids their own too; it stops counting and another one can be taken."""
    qs = [q for q in world.railway_bank["questions"] if q["required"]]

    def take():
        return world.client.post(f"{API}/railway", headers=world.h("sa"), json=dict(
            id=str(uuid.uuid4()), journey_id=world.journey["id"], railway_employee_id="R1", official_name="Insp. Rao", coach_code="B1",
            journey_day=1, device_timestamp=now_iso(), latitude=23.1, longitude=79.9, ratings=[{"question_id": q["id"], "value": 4} for q in qs]))

    def void(fb, by, status="rejected"):
        return world.client.post(f"{API}/railway/{fb['id']}/review", headers=world.h(by), json={"status": status, "remarks": "By mistake"})

    def counts():
        return (world.client.get(f"/api/v1/journeys/{world.journey['id']}/summary", headers=world.h("manager")).json()["railway_feedback"],
                world.client.get(f"/api/v1/dashboard/divisions/{world.a.id}", headers=world.h("manager")).json()["railway_feedback_today"])

    first, second = take().json(), take().json()
    assert take().json()["error"]["code"] == "railway_feedback_limit" and counts() == (2, 2)
    assert void(first, "sup").status_code == 403
    assert void(first, "sa", "verified").json()["error"]["code"] == "self_review"
    assert void(first, "sa").json()["verification_status"] == "rejected"  # their own
    assert counts() == (1, 1)
    assert take().status_code == 201
    assert void(second, "manager").status_code == 200 and counts() == (1, 1)


def test_questions_endpoint_filters_by_coach_class(world):
    r = world.client.get(f"{API}/questions?journey_id={world.journey['id']}&coach_code=S1", headers=world.h("sup"))
    assert [q["text_en"] for q in r.json()] == ["Toilet cleaning", "Staff behaviour"]


def test_general_coaches_get_their_own_questions(world):
    """GEN (general, unreserved) is a class of its own: a question can be for General coaches only, or not for them."""
    train = world.create_train(train_no="12002", coaches=[
        {"code": "B1", "classification": "AC"}, {"code": "S1", "classification": "NON_AC"},
        {"code": "GEN1", "classification": "GEN"}])
    journey = world.create_journey(train=train)
    r = world.client.post(f"{API}/question-banks", headers=world.h("admin"), json=dict(
        division_id=str(world.a.id), audience="passenger", name="passenger v2", scale_min=1, scale_max=5,
        questions=[dict(text_en="Toilet cleaning"),
                   dict(text_en="Bedroll quality", applies_non_ac=False, applies_gen=False),
                   dict(text_en="Seats and floor of the general coach", applies_ac=False, applies_non_ac=False)]))
    assert r.status_code == 201, r.text
    assert r.json()["questions"][2]["applies_gen"] is True and r.json()["questions"][1]["applies_gen"] is False
    world.client.post(f"{API}/question-banks/{r.json()['id']}/activate", headers=world.h("admin"))
    asked = lambda coach: [q["text_en"] for q in world.client.get(  # noqa: E731
        f"{API}/questions?journey_id={journey['id']}&coach_code={coach}", headers=world.h("sup")).json()]
    assert asked("B1") == ["Toilet cleaning", "Bedroll quality"]
    assert asked("S1") == ["Toilet cleaning"]
    assert asked("GEN1") == ["Toilet cleaning", "Seats and floor of the general coach"]
    bad = world.client.post(f"{API}/question-banks", headers=world.h("admin"), json=dict(
        division_id=str(world.a.id), audience="passenger", name="passenger v3", scale_min=1, scale_max=5,
        questions=[dict(text_en="Nowhere", applies_ac=False, applies_non_ac=False, applies_gen=False)]))
    assert bad.status_code == 422


def test_void_by_reviewer(world, fakes):
    fb = verified_feedback(world, fakes)
    r = world.client.post(f"{API}/passenger/{fb['id']}/complete", headers=world.h("sup"), json={"ratings": ratings(world)})
    assert r.json()["status"] == "completed"  # submitted: the collector can no longer void it
    assert world.client.post(f"{API}/passenger/{fb['id']}/void", headers=world.h("sup"), json={"reason": "duplicate"}).status_code == 403
    r = world.client.post(f"{API}/passenger/{fb['id']}/void", headers=world.h("manager"), json={"reason": "fraudulent entry"})
    assert r.json()["status"] == "void"
    assert world.db.get(PassengerFeedback, uuid.UUID(fb["id"])).void_reason == "fraudulent entry"


def test_assign_bank_to_stations(world):
    """Assign puts a copy of a bank (questions and answer options) at each chosen station and makes it active there."""
    r = world.client.post(f"{API}/question-banks", headers=world.h("sa"), json=dict(
        audience="passenger", name="Standard passenger", option_labels=["Poor", "Average", "Good", "Very Good", "Excellent"],
        questions=[dict(text_en="Toilet cleaning", text_hi="शौचालय")]))
    assert r.status_code == 201, r.text
    bank = r.json()
    assert (bank["scale_min"], bank["scale_max"]) == (1, 5)
    assert world.client.post(f"{API}/question-banks/{bank['id']}/assign", headers=world.h("admin"),
                             json={"division_ids": [str(world.b.id)]}).status_code == 403
    r = world.client.post(f"{API}/question-banks/{bank['id']}/assign", headers=world.h("sa"),
                          json={"division_ids": [str(world.a.id), str(world.b.id)]})
    assert r.status_code == 200, r.text
    assert sorted(x["division_id"] for x in r.json()) == sorted([str(world.a.id), str(world.b.id)])
    for div in (world.a, world.b):
        banks = world.client.get(f"{API}/question-banks?division_id={div.id}", headers=world.h("sa")).json()
        active = [x for x in banks if x["is_active"] and x["audience"] == "passenger"]
        assert len(active) == 1 and active[0]["option_labels"][4] == "Excellent"
        assert active[0]["questions"][0]["text_hi"] == "शौचालय"


def _bank_body(bank, questions, **kw):
    return dict(audience=bank["audience"], name=kw.get("name", bank["name"]), scale_min=kw.get("scale_min", 1),
                scale_max=kw.get("scale_max", 5), questions=questions)


def _q(q, **kw):
    keep = ("id", "text_en", "text_hi", "applies_ac", "applies_non_ac", "applies_gen", "required", "answer_type")
    return {**{k: q[k] for k in keep}, **kw}


def test_edit_bank_in_place(world, fakes):
    """Edit changes the bank itself (no "revised" copy): questions keep their ids and answers, new ones are added,
    left-out ones removed -- but an answered question stays, and the number of faces is fixed once used."""
    bank = world.passenger_bank
    q1, q2, q3 = bank["questions"]
    url = f"{API}/question-banks/{bank['id']}"
    r = world.client.put(url, headers=world.h("admin"), json=_bank_body(bank, [
        _q(q2), _q(q1, text_en="Toilet cleaning and disinfection"), dict(text_en="Glue board on demand")], name="Passenger v1b"))
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["id"] == bank["id"] and out["name"] == "Passenger v1b" and out["is_active"]
    assert [(q["position"], q["text_en"]) for q in out["questions"]] == [
        (1, "Bedroll quality"), (2, "Toilet cleaning and disinfection"), (3, "Glue board on demand")]
    assert [q["id"] for q in out["questions"][:2]] == [q2["id"], q1["id"]] and q3["id"] not in {q["id"] for q in out["questions"]}
    assert world.client.put(url, headers=world.h("jan"), json=_bank_body(bank, [_q(q1)])).status_code == 403

    fb = verified_feedback(world, fakes)
    answers = [{"question_id": q["id"], "value": 4} for q in out["questions"] if q["required"]]
    assert world.client.post(f"{API}/passenger/{fb['id']}/complete", headers=world.h("sup"),
                             json={"ratings": answers}).status_code == 200
    gone = world.client.put(url, headers=world.h("admin"), json=_bank_body(bank, [_q(out["questions"][0])]))
    assert gone.status_code == 422 and gone.json()["error"]["code"] == "question_answered"
    faces = world.client.put(url, headers=world.h("admin"), json=_bank_body(
        bank, [_q(q) for q in out["questions"]], scale_max=4))
    assert faces.status_code == 422 and faces.json()["error"]["code"] == "bank_faces_in_use"
    retext = world.client.put(url, headers=world.h("admin"), json=_bank_body(
        bank, [_q(q, text_hi="नया") for q in out["questions"]]))
    assert retext.status_code == 200 and all(q["text_hi"] == "नया" for q in retext.json()["questions"])


def test_deactivate_and_delete_bank(world, fakes):
    url = f"{API}/question-banks"
    draft = world.client.post(url, headers=world.h("admin"), json=dict(
        division_id=str(world.a.id), audience="passenger", name="Draft", scale_min=1, scale_max=5,
        questions=[dict(text_en="Toilet cleaning")])).json()
    assert world.client.delete(f"{url}/{draft['id']}", headers=world.h("admin")).status_code == 204
    bank = world.passenger_bank
    active = world.client.delete(f"{url}/{bank['id']}", headers=world.h("admin"))
    assert active.status_code == 409 and active.json()["error"]["code"] == "bank_active"
    fb = verified_feedback(world, fakes)
    assert world.client.post(f"{API}/passenger/{fb['id']}/complete", headers=world.h("sup"),
                             json={"ratings": ratings(world)}).status_code == 200
    r = world.client.post(f"{url}/{bank['id']}/deactivate", headers=world.h("admin"))
    assert r.status_code == 200 and r.json()["is_active"] is False
    used = world.client.delete(f"{url}/{bank['id']}", headers=world.h("admin"))
    assert used.status_code == 409 and used.json()["error"]["code"] == "bank_in_use"


def test_use_bank_at_all_stations(world):
    """Assign > All stations: the bank becomes the active default and the stations' own banks of the audience
    are switched off, so every station asks it. The list can show every bank at once (all=true)."""
    bank = world.client.post(f"{API}/question-banks", headers=world.h("sa"), json=dict(
        audience="passenger", name="OBHS", scale_min=1, scale_max=5, questions=[dict(text_en="Toilet cleaning")])).json()
    assert world.client.post(f"{API}/question-banks/{bank['id']}/assign", headers=world.h("admin"),
                             json={"all_stations": True}).status_code == 403
    assert world.client.post(f"{API}/question-banks/{bank['id']}/assign", headers=world.h("sa"), json={}).status_code == 422
    r = world.client.post(f"{API}/question-banks/{bank['id']}/assign", headers=world.h("sa"), json={"all_stations": True})
    assert r.status_code == 200, r.text
    every = {b["id"]: b for b in world.client.get(f"{API}/question-banks?all=true", headers=world.h("sa")).json()}
    assert every[bank["id"]]["is_active"] and every[bank["id"]]["division_id"] is None
    assert every[world.passenger_bank["id"]]["is_active"] is False and every[world.railway_bank["id"]]["is_active"]
    qs = world.client.get(f"{API}/questions", params={"journey_id": world.journey["id"]}, headers=world.h("sup")).json()
    assert [q["text_en"] for q in qs] == ["Toilet cleaning"]


def test_master_otp_verifies_and_is_audited(world, fakes, monkeypatch):
    from pydantic import SecretStr

    from app.config import get_settings
    from app.models import AuditLog
    monkeypatch.setattr(get_settings(), "feedback_master_otp", SecretStr("246810"))
    valid_pnr(fakes)
    fb = start(world).json()
    world.client.post(f"{API}/passenger/{fb['id']}/verify-pnr", headers=world.h("sup"))
    world.client.post(f"{API}/passenger/{fb['id']}/send-otp", headers=world.h("sup"))
    r = world.client.post(f"{API}/passenger/{fb['id']}/verify-otp", headers=world.h("sup"), json={"code": "246810"})
    assert r.status_code == 200 and r.json()["status"] == "verified", r.text
    log = world.db.scalar(select(AuditLog).where(AuditLog.action == "feedback.passenger.otp_verified"))
    assert log.changes["via"] == "master_otp"


def test_master_otp_skips_disabled_sms(world, fakes, monkeypatch):
    from pydantic import SecretStr

    from app.config import get_settings
    monkeypatch.setattr(get_settings(), "feedback_master_otp", SecretStr("246810"))
    monkeypatch.setattr(fakes[1], "enabled", False, raising=False)
    fb = start(world).json()
    r = world.client.post(f"{API}/passenger/{fb['id']}/send-otp", headers=world.h("sup"))
    assert r.status_code == 200, r.text
    assert fakes[1].sent == []  # no SMS went out
    r = world.client.post(f"{API}/passenger/{fb['id']}/verify-otp", headers=world.h("sup"), json={"code": "246810"})
    assert r.json()["otp_status"] == "verified"


def test_no_master_otp_by_default(world, fakes):
    fb = start(world).json()
    world.client.post(f"{API}/passenger/{fb['id']}/send-otp", headers=world.h("sup"))
    wrong = "000000" if fakes[1].last_code != "000000" else "111111"
    r = world.client.post(f"{API}/passenger/{fb['id']}/verify-otp", headers=world.h("sup"), json={"code": wrong})
    assert r.json()["error"]["code"] == "otp_invalid"


def test_feedback_lists_filter_by_station(world, fakes):
    """The Feedback screens' station picker: passenger and railway lists narrow to one division."""
    valid_pnr(fakes)
    assert start(world).status_code == 201
    qs = world.railway_bank["questions"]
    assert world.client.post(f"{API}/railway", headers=world.h("sup"), json=dict(
        id=str(uuid.uuid4()), journey_id=world.journey["id"], railway_employee_id="R1", official_name="Insp. Rao",
        journey_day=1, device_timestamp=now_iso(), latitude=23.1, longitude=79.9,
        ratings=[{"question_id": q["id"], "value": 5} for q in qs if q["required"]])).status_code == 201
    h = world.h("manager")
    for kind in ("passenger", "railway"):
        here = world.client.get(f"{API}/{kind}", headers=h, params={"division_id": str(world.a.id)}).json()
        elsewhere = world.client.get(f"{API}/{kind}", headers=h, params={"division_id": str(world.b.id)}).json()
        assert here["total"] == 1, kind
        assert elsewhere["total"] == 0, kind


def test_google_form_style_question_types(world, fakes):
    """A bank mixes rating (emoji), choice (radio), checkbox and text questions; each answer must fit its type,
    the answers come back as given, and only the rating questions count towards PSI."""
    r = world.client.post(f"{API}/question-banks", headers=world.h("admin"), json=dict(
        division_id=str(world.a.id), audience="passenger", name="passenger forms", option_labels=["Poor", "Average", "Good", "Very Good", "Excellent"],
        questions=[dict(text_en="Toilet cleaning", psi_weight=2),
                   dict(text_en="How often was the coach cleaned?", answer_type="choice", options=["Once", "Twice", "More"], psi_weight=5),
                   dict(text_en="What was cleaned?", answer_type="checkbox", options=["Toilet", "Floor", "Basin"]),
                   dict(text_en="Anything else?", answer_type="text", required=False, options=["ignored"])]))
    assert r.status_code == 201, r.text
    qs = r.json()["questions"]
    assert [q["answer_type"] for q in qs] == ["rating", "choice", "checkbox", "text"]
    assert qs[1]["options"] == ["Once", "Twice", "More"] and qs[1]["psi_weight"] is None  # not a rating: no PSI weight
    assert qs[0]["options"] is None and qs[3]["options"] is None
    bad = world.client.post(f"{API}/question-banks", headers=world.h("admin"), json=dict(
        division_id=str(world.a.id), audience="passenger", name="one option", scale_min=1, scale_max=5,
        questions=[dict(text_en="Pick", answer_type="choice", options=["Only"])]))
    assert bad.status_code == 422
    world.client.post(f"{API}/question-banks/{r.json()['id']}/activate", headers=world.h("admin"))

    fb = verified_feedback(world, fakes)
    url = f"{API}/passenger/{fb['id']}/complete"
    good = [{"question_id": qs[0]["id"], "value": 5}, {"question_id": qs[1]["id"], "value": 2},
            {"question_id": qs[2]["id"], "choices": [3, 1]}, {"question_id": qs[3]["id"], "text": "  Very clean  "}]
    wrong = [dict(good[0]), {"question_id": qs[1]["id"], "value": 4}, good[2]]  # only 3 options
    r = world.client.post(url, headers=world.h("sup"), json={"ratings": wrong})
    assert r.status_code == 422 and r.json()["error"]["code"] == "invalid_answer", r.text
    r = world.client.post(url, headers=world.h("sup"), json={"ratings": [good[0], good[1], {"question_id": qs[2]["id"], "value": 1}]})
    assert r.status_code == 422
    r = world.client.post(url, headers=world.h("sup"), json={"ratings": good})
    assert r.status_code == 200, r.text
    answers = {a["question_id"]: a for a in r.json()["ratings"]}
    assert answers[qs[2]["id"]]["choices"] == [1, 3] and answers[qs[3]["id"]]["text"] == "Very clean"
    assert answers[qs[1]["id"]]["value"] == 2 and answers[qs[3]["id"]]["value"] is None
    assert world.client.post(url, headers=world.h("sup"), json={"ratings": good}).status_code == 200  # idempotent replay

    from app.models import QuestionBank
    from app.services.reports import _psi_weights
    weights, weighting = _psi_weights(world.db.get(QuestionBank, uuid.UUID(r.json()["bank_id"])))
    assert weights == {uuid.UUID(qs[0]["id"]): 2.0} and weighting == "configured"


# ---- PNR checked against the coach before the OTP; OTP entered with the answers --------------------------------


def check_pnr(world, pnr="1234567890", coach="B1"):
    return world.client.post(f"{API}/passenger/check-pnr", headers=world.h("sup"), json=dict(
        journey_id=world.journey["id"], coach_code=coach, journey_day=1, pnr=pnr))


def test_pnr_for_another_coach_is_refused_before_anything_is_saved(world, fakes):
    valid_pnr(fakes, coaches=("S1",))
    r = check_pnr(world, coach="B1")
    assert r.status_code == 200, r.text
    assert r.json()["ok"] is False and r.json()["reason"] == "PNR is for coach S1, not coach B1"
    assert r.json()["ticket_coaches"] == ["S1"]
    world.db.rollback()
    assert world.db.scalar(select(PassengerFeedback)) is None  # nothing created, no OTP sent
    assert fakes[1].sent == []
    assert check_pnr(world, coach="S1").json()["ok"] is True
    calls = len(fakes[2].calls)

    # Verifying the record later neither asks the provider again nor moves the feedback to another coach.
    fb = start(world, coach="B1").json()
    fb = world.client.post(f"{API}/passenger/{fb['id']}/verify-pnr", headers=world.h("sup")).json()
    assert (fb["status"], fb["coach_code"], fb["void_reason"]) == ("void", "B1", "PNR is for coach S1, not coach B1")
    assert len(fakes[2].calls) == calls  # the stored answer was used


def test_otp_is_checked_with_the_answers(world, fakes):
    valid_pnr(fakes)
    assert check_pnr(world).json()["ok"] is True
    fb = start(world).json()
    assert world.client.post(f"{API}/passenger/{fb['id']}/verify-pnr", headers=world.h("sup")).json()["pnr_status"] == "valid"
    assert world.client.post(f"{API}/passenger/{fb['id']}/send-otp", headers=world.h("sup")).status_code == 200
    url = f"{API}/passenger/{fb['id']}/complete"
    wrong = "000000" if fakes[1].last_code != "000000" else "111111"
    r = world.client.post(url, headers=world.h("sup"), json={"ratings": ratings(world), "otp": wrong})
    assert r.status_code == 422 and r.json()["error"]["code"] == "otp_invalid"
    got = world.client.get(f"{API}/passenger/{fb['id']}", headers=world.h("sup")).json()
    assert (got["status"], got["otp_status"], got["ratings"]) == ("draft", "sent", [])  # nothing stored
    # Answers that do not fit are refused before the code is used up.
    r = world.client.post(url, headers=world.h("sup"), json={
        "ratings": [{"question_id": str(uuid.uuid4()), "value": 4}], "otp": fakes[1].last_code})
    assert r.status_code == 422 and r.json()["error"]["code"] == "invalid_question"
    assert world.client.get(f"{API}/passenger/{fb['id']}", headers=world.h("sup")).json()["otp_status"] == "sent"
    r = world.client.post(url, headers=world.h("sup"), json={"ratings": ratings(world), "otp": fakes[1].last_code})
    assert r.status_code == 200, r.text
    assert (r.json()["status"], r.json()["otp_status"], len(r.json()["ratings"])) == ("completed", "verified", 2)


# ---- master settings (Super Admin, app-wide) and "Agree without OTP" -------------------------------------------

def set_master(world, **kw):
    body = {"pnr_fetch_enabled": True, "sms_enabled": True, **kw}
    return world.client.put("/api/v1/settings/master", headers=world.h("sa"), json=body)


def test_only_super_admin_sets_master_settings(world):
    r = world.client.get("/api/v1/settings/master", headers=world.h("sup"))
    assert r.status_code == 200 and r.json()["pnr_fetch_enabled"] is True and r.json()["sms_enabled"] is True
    r = world.client.put("/api/v1/settings/master", headers=world.h("admin"), json={"pnr_fetch_enabled": False, "sms_enabled": True})
    assert r.status_code == 403
    r = set_master(world, pnr_fetch_enabled=False)
    assert r.status_code == 200 and r.json()["pnr_fetch_enabled"] is False
    assert world.client.get("/api/v1/settings/master", headers=world.h("sup")).json()["pnr_fetch_enabled"] is False


def test_pnr_fetch_off_keeps_the_pnr_unchecked(world, fakes):
    assert set_master(world, pnr_fetch_enabled=False).status_code == 200
    r = world.client.post(f"{API}/passenger/check-pnr", headers=world.h("sup"), json=dict(
        journey_id=world.journey["id"], coach_code="B1", journey_day=1, pnr="1234567890"))
    assert r.json()["ok"] is True and r.json()["skipped"] is True
    fb = start(world).json()
    assert fb["pnr"] == "1234567890" and fb["pnr_status"] == "not_required" and fb["repnr_check"] == 0
    assert fakes[2].calls == []  # the PNR service was never asked


def test_pnr_fetch_switched_off_after_start(world, fakes):
    valid_pnr(fakes)
    fb = start(world).json()
    assert fb["pnr_status"] == "pending" and fb["repnr_check"] is None
    set_master(world, pnr_fetch_enabled=False)
    r = world.client.post(f"{API}/passenger/{fb['id']}/verify-pnr", headers=world.h("sup"))
    assert r.status_code == 200 and r.json()["pnr_status"] == "not_required" and r.json()["repnr_check"] == 0


def _recheck(db, fakes):
    from app.services.feedback import recheck_pnrs
    return recheck_pnrs(db, fakes[2])


def _saved_while_off(world, **kw):
    """A completed feedback taken while PNR fetching (and SMS) is off."""
    set_master(world, pnr_fetch_enabled=False, sms_enabled=False)
    fb = start(world, **kw).json()
    world.client.post(f"{API}/passenger/{fb['id']}/send-otp", headers=world.h("sup"))
    r = world.client.post(f"{API}/passenger/{fb['id']}/complete", headers=world.h("sup"),
                          json={"ratings": ratings(world), "otp": "4321"})
    assert r.status_code == 200 and (r.json()["status"], r.json()["repnr_check"]) == ("completed", 0), r.text
    return fb


def _passenger(world, fb):
    return world.client.get(f"{API}/passenger/{fb['id']}", headers=world.h("sup")).json()


def test_recheck_waits_for_pnr_fetching_then_marks_valid(world, fakes, db):
    fb = _saved_while_off(world)
    assert _recheck(db, fakes)["skipped"] is True  # still off: nothing asked
    db.rollback()
    assert fakes[2].calls == []
    valid_pnr(fakes)
    set_master(world, pnr_fetch_enabled=True)  # switching it on checks what is waiting, without the scheduled run
    got = _passenger(world, fb)
    assert (got["repnr_check"], got["pnr_status"], got["status"]) == (1, "valid", "completed")
    assert got["pnr_details"]["rechecked"] is True
    assert _recheck(db, fakes)["checked"] == 0  # done once


def test_recheck_voids_an_invalid_pnr_and_frees_its_place(world, fakes, db):
    """A bad ticket found by the re-check does not count: the coach takes another feedback in its place."""
    fb = _saved_while_off(world)
    draft = start(world, pnr="2234567890", mobile="9123456780").json()
    fakes[2].results["1234567890"] = PnrResult(found=True, train_number="99999", train_name="Other", coach_ids=frozenset({"B1"}))
    set_master(world, pnr_fetch_enabled=True, sms_enabled=False)
    got = _passenger(world, fb)
    assert (got["repnr_check"], got["pnr_status"], got["status"]) == (1, "invalid", "void")
    assert got["void_reason"] == got["pnr_details"]["reason"] == "PNR is for a different train"
    # one still being answered says why it cannot be submitted
    r = world.client.post(f"{API}/passenger/{draft['id']}/complete", headers=world.h("sup"), json={"ratings": ratings(world), "otp": "4321"})
    assert r.status_code == 422 and r.json()["error"]["code"] == "feedback_void" and "PNR not found" in r.json()["error"]["message"]
    again = verified_feedback_sms_off(world, fakes)
    assert again["status"] == "verified"  # the same passenger and coach, with a ticket that fits


def verified_feedback_sms_off(world, fakes):
    valid_pnr(fakes, "3234567890")
    fb = start(world, pnr="3234567890").json()
    world.client.post(f"{API}/passenger/{fb['id']}/verify-pnr", headers=world.h("sup"))
    world.client.post(f"{API}/passenger/{fb['id']}/send-otp", headers=world.h("sup"))
    return world.client.post(f"{API}/passenger/{fb['id']}/verify-otp", headers=world.h("sup"), json={"code": "432100"}).json()


def test_recheck_keeps_feedback_whose_pnr_the_railway_dropped(world, fakes, db):
    """PNRs disappear some days after the trip: "not found" once the journey has ended voids nothing."""
    from app.models import Journey
    fb = _saved_while_off(world)
    j = db.get(Journey, uuid.UUID(world.journey["id"]))
    shift = (j.end_date - today_ist()) + timedelta(days=5)
    for col in ("journey_date", "linked_journey_date", "end_date", "outbound_end_date"):
        if getattr(j, col) is not None:
            setattr(j, col, getattr(j, col) - shift)
    db.commit()
    set_master(world, pnr_fetch_enabled=True, sms_enabled=False)
    got = world.client.get(f"{API}/passenger/{fb['id']}", headers=world.h("manager")).json()
    assert (got["repnr_check"], got["pnr_status"], got["status"]) == (1, "invalid", "completed")


def _check_now(world, by="sup", journey=True):
    return world.client.post(f"{API}/passenger/recheck-pnrs", headers=world.h(by), json={"journey_id": world.journey["id"]} if journey else {})


def test_check_now_button(world, fakes, db):
    fb = _saved_while_off(world)
    assert _check_now(world).json()["error"]["code"] == "pnr_fetch_disabled"
    fakes[2].down = True
    set_master(world, pnr_fetch_enabled=True)  # its own check meets an outage: the record keeps waiting
    r = _check_now(world).json()
    assert (r["checked"], r["remaining"]) == (0, 1) and r["stopped"]
    fakes[2].down = False
    valid_pnr(fakes)
    assert _check_now(world, by="sup2").status_code in (403, 404)  # not on this journey
    assert _check_now(world, by="jan").status_code == 403
    assert _check_now(world).json() == dict(checked=1, valid=1, invalid=0, remaining=0, stopped=None)
    assert _passenger(world, fb)["pnr_status"] == "valid"
    assert _check_now(world, by="manager", journey=False).status_code == 403  # every journey: Super Admin
    assert _check_now(world, by="sa", journey=False).json()["checked"] == 0


def test_recheck_takes_invalid_feedback_an_earlier_check_kept(world, fakes, db):
    """Before, the re-check only marked a bad PNR invalid: such feedback stayed on its place and was never asked again."""
    from app.models import Journey
    fb = _saved_while_off(world)
    fakes[2].down = True
    set_master(world, pnr_fetch_enabled=True)
    fakes[2].down = False

    def kept(minutes_ago):
        db.rollback()
        row = db.get(PassengerFeedback, uuid.UUID(fb["id"]))
        row.status, row.void_reason, row.repnr_check, row.pnr_status = "completed", None, 1, "invalid"
        row.pnr_checked_at = utcnow() - timedelta(minutes=minutes_ago)
        db.commit()

    kept(minutes_ago=1)
    assert _check_now(world).json()["checked"] == 0  # asked a moment ago
    kept(minutes_ago=60)
    assert _recheck(db, fakes)["invalid"] == 1  # the scheduled run takes it too while the journey runs
    assert _passenger(world, fb)["status"] == "void"

    kept(minutes_ago=60)
    j = db.get(Journey, uuid.UUID(world.journey["id"]))
    shift = (j.end_date - today_ist()) + timedelta(days=2)
    for col in ("journey_date", "linked_journey_date", "end_date", "outbound_end_date"):
        if getattr(j, col) is not None:
            setattr(j, col, getattr(j, col) - shift)
    db.commit()
    assert _recheck(db, fakes)["checked"] == 0  # over: only when asked for
    assert _check_now(world, by="manager").json()["invalid"] == 1
    got = world.client.get(f"{API}/passenger/{fb['id']}", headers=world.h("manager")).json()
    assert got["status"] == "completed"  # not found any more proves nothing


def test_railway_feedback_asks_the_passenger_questions_of_the_coach(world):
    """Without a railway question bank, an official is asked what passengers of that coach are asked."""
    ask = lambda coach: [q["text_en"] for q in world.client.get(f"{API}/questions", headers=world.h("sup"), params=dict(  # noqa: E731
        journey_id=world.journey["id"], audience="railway", coach_code=coach)).json()]
    world.client.post(f"{API}/question-banks/{world.railway_bank['id']}/deactivate", headers=world.h("admin"))
    assert ask("B1") == ["Toilet cleaning", "Bedroll quality", "Staff behaviour"]
    assert ask("S1") == ["Toilet cleaning", "Staff behaviour"]

    def railway(coach, coach_class):
        return world.client.post(f"{API}/railway", headers=world.h("sup"), json=dict(
            id=str(uuid.uuid4()), journey_id=world.journey["id"], railway_employee_id="R1", official_name="Insp. Rao",
            coach_code=coach, journey_day=1, device_timestamp=now_iso(), latitude=23.1, longitude=79.9,
            ratings=ratings(world, coach_class)))
    assert railway("S1", "AC").status_code == 422  # an AC question does not apply to a non-AC coach
    r = railway("S1", "NON_AC")
    assert r.status_code == 201 and r.json()["bank_id"] == world.passenger_bank["id"], r.text
    today = str(today_ist())
    rep = world.client.get("/api/v1/reports/feedback/railway", headers=world.h("manager"), params=dict(
        date_from=today, date_to=today, bank_id=world.passenger_bank["id"])).json()
    assert rep["total"] == 1 and rep["questions"][0]["average"] == 4.0


def test_sms_off_accepts_any_dummy_otp_and_keeps_it(world, fakes):
    set_master(world, sms_enabled=False)
    valid_pnr(fakes)
    fb = start(world).json()
    assert fb["otp_status"] == "not_sent"  # the OTP step stays
    world.client.post(f"{API}/passenger/{fb['id']}/verify-pnr", headers=world.h("sup"))
    r = world.client.post(f"{API}/passenger/{fb['id']}/send-otp", headers=world.h("sup"))
    assert r.status_code == 200 and r.json()["otp_status"] == "sent" and r.json()["sms_disabled"] is True
    assert fakes[1].sent == []  # no SMS went out
    assert world.client.get(f"{API}/passenger/{fb['id']}", headers=world.h("sup")).json()["sms_disabled"] is True
    r = world.client.post(f"{API}/passenger/{fb['id']}/complete", headers=world.h("sup"),
                          json={"ratings": ratings(world), "otp": "1234"})
    assert r.status_code == 200, r.text
    assert (r.json()["status"], r.json()["otp_status"], r.json()["temp_otp"]) == ("completed", "verified", "1234")


def test_agree_without_otp(world, fakes):
    valid_pnr(fakes)
    fb = start(world).json()
    world.client.post(f"{API}/passenger/{fb['id']}/verify-pnr", headers=world.h("sup"))
    world.client.post(f"{API}/passenger/{fb['id']}/send-otp", headers=world.h("sup"))
    url = f"{API}/passenger/{fb['id']}/complete"
    body = {"ratings": ratings(world), "otp": "1111", "agree_without_otp": True}
    assert world.client.get(f"{API}/passenger/{fb['id']}", headers=world.h("sup")).json()["otp_agree_allowed"] is False
    r = world.client.post(url, headers=world.h("sup"), json=body)
    assert r.status_code == 403 and r.json()["error"]["code"] == "otp_agree_not_allowed"

    world.client.put(f"/api/v1/divisions/{world.a.id}/policy", headers=world.h("admin"), json={"passenger_otp_agree_allowed": True})
    assert world.client.get(f"{API}/passenger/{fb['id']}", headers=world.h("sup")).json()["otp_agree_allowed"] is True
    r = world.client.post(url, headers=world.h("sup"), json=body)
    assert r.status_code == 200, r.text
    assert (r.json()["status"], r.json()["otp_status"], r.json()["temp_otp"]) == ("completed", "verified", "1111")


def test_unfinished_feedback_is_never_kept(world, fakes):
    """A feedback is complete or nothing: the collector may discard their own unfinished one, and one left part way
    is voided when they start the next, so it never holds the PNR, the mobile or the coach slot."""
    valid_pnr(fakes)
    left = start(world).json()
    assert left["status"] == "draft"
    discarded = start(world, pnr="1234567891", mobile="9123456780").json()
    r = world.client.post(f"{API}/passenger/{discarded['id']}/void", headers=world.h("sup"), json={"reason": "Not finished"})
    assert r.status_code == 200 and r.json()["status"] == "void"
    got = world.client.get(f"{API}/passenger/{left['id']}", headers=world.h("sup")).json()
    assert got["status"] == "void" and got["void_reason"].startswith("Not finished")
    # Its PNR and mobile are free again.
    again = start(world)
    assert again.status_code == 201 and again.json()["status"] == "draft"
