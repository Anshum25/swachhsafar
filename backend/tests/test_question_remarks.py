"""Remarks on items answered Not attended (migration 0069): a rating question can be set to open a remarks box when
answered with the bank's Not attended face. The remark is optional and is kept on the answer (answer_text), so it
reaches the reports (and the railway's printed form) with the answer."""
import uuid
from datetime import timedelta

from app.timeutil import today_ist
from app.models import QuestionBank
from app.services.feedback import _copy_bank
from tests.factories import now_iso

API = "/api/v1/feedback"
FACES = ["Not attended", "Poor", "Satisfactory", "Very Good"]  # worst first: Not attended is value 1


def test_remark_on_not_attended_is_kept_with_the_answer(world):
    r = world.client.put(f"/api/v1/trains/{world.train['id']}/question-banks/railway", headers=world.h("admin"), json=dict(
        audience="railway", name="TS-12", option_labels=FACES, questions=[
            dict(text_en="Cleaning of toilets", remarks_on_not_attended=True),
            dict(text_en="General cleaning", remarks_on_not_attended=False),
            dict(text_en="Anything else", answer_type="text", required=False, remarks_on_not_attended=True)]))
    assert r.status_code == 200, r.text
    toilets, general, other = r.json()["questions"]
    # only a rating question asks for remarks
    assert (toilets["remarks_on_not_attended"], general["remarks_on_not_attended"], other["remarks_on_not_attended"]) == (True, False, False)

    r = world.client.post(f"{API}/railway", headers=world.h("sup"), json=dict(
        id=str(uuid.uuid4()), journey_id=world.journey["id"], railway_employee_id="R1", official_name="S. Sharma",
        coach_code="B1", journey_day=1, device_timestamp=now_iso(), latitude=23.1, longitude=79.9,
        ratings=[{"question_id": toilets["id"], "value": 1, "text": "  Janitor absent all night  "},
                 {"question_id": general["id"], "value": 1}]))  # the remark is optional
    assert r.status_code == 201, r.text
    got = {a["question_id"]: a for a in r.json()["ratings"]}
    assert got[toilets["id"]]["value"] == 1 and got[toilets["id"]]["text"] == "Janitor absent all night"
    assert got[general["id"]]["text"] is None

    period = {"date_from": (today_ist() - timedelta(days=7)).isoformat(), "date_to": today_ist().isoformat()}
    [sheet] = world.client.get("/api/v1/reports/railway-feedback-sheets", params=period, headers=world.h("manager")).json()
    [entry] = next(row for row in sheet["rows"] if row["coach_code"] == "B1")["days"]["1"]
    first = entry["answers"][0]
    assert (first["picked"], first["options"][0], first["text"]) == ([0], "Not attended", "Janitor absent all night")


def test_a_copied_bank_keeps_the_setting(world):
    r = world.client.put(f"/api/v1/trains/{world.train['id']}/question-banks/passenger", headers=world.h("admin"), json=dict(
        audience="passenger", name="S4 form", option_labels=FACES, questions=[dict(text_en="Toilets", remarks_on_not_attended=True)]))
    assert r.status_code == 200, r.text
    bank = world.db.get(QuestionBank, uuid.UUID(r.json()["id"]))
    assert [q.remarks_on_not_attended for q in _copy_bank(bank, None).questions] == [True]


def test_remarks_on_answers_picked_in_the_bank(world):
    """Migration 0070: any answers can open the remarks box (e.g. Poor), kept per question; values off the scale go."""
    five = ["Poor", "Average", "Good", "Very Good", "Excellent"]
    r = world.client.put(f"/api/v1/trains/{world.train['id']}/question-banks/passenger", headers=world.h("admin"), json=dict(
        audience="passenger", name="Passenger", option_labels=five, questions=[
            dict(text_en="Toilets", remarks_on_values=[2, 1, 1, 9]),
            dict(text_en="Linen"),
            dict(text_en="Anything else", answer_type="text", required=False, remarks_on_values=[1])]))
    assert r.status_code == 200, r.text
    toilets, linen, other = r.json()["questions"]
    assert (toilets["remarks_on_values"], linen["remarks_on_values"], other["remarks_on_values"]) == ([1, 2], None, None)
    bank = world.db.get(QuestionBank, uuid.UUID(r.json()["id"]))
    assert [q.remarks_on_values for q in _copy_bank(bank, None).questions] == [[1, 2], None, None]


def test_an_emoji_per_rating_face(world):
    """Migration 0071: each face can show an emoji instead of the drawn face ("" keeps it); kept on a copy."""
    five = ["Poor", "Average", "Good", "Very Good", "Excellent"]
    url = f"/api/v1/trains/{world.train['id']}/question-banks/passenger"
    body = dict(audience="passenger", name="Passenger", option_labels=five, questions=[dict(text_en="Toilets")])
    r = world.client.put(url, headers=world.h("admin"), json={**body, "option_emojis": ["😞", " 😕 ", "", "🙂", "😄"]})
    assert r.status_code == 200, r.text
    assert r.json()["option_emojis"] == ["😞", "😕", "", "🙂", "😄"]
    bank = world.db.get(QuestionBank, uuid.UUID(r.json()["id"]))
    assert _copy_bank(bank, None).option_emojis == ["😞", "😕", "", "🙂", "😄"]
    # one per face, or none
    assert world.client.put(url, headers=world.h("admin"), json={**body, "option_emojis": ["😞", "😄"]}).status_code == 422
    r = world.client.put(url, headers=world.h("admin"), json={**body, "option_emojis": ["", "", "", "", ""]})
    assert r.status_code == 200 and r.json()["option_emojis"] is None
