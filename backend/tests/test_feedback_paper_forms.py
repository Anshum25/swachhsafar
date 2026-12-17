"""The railway's paper feedback forms (Masters > Feedback forms, migration 0068): Super Admin keeps them, a question
bank names one for AC coaches and one for the others, and the feedback report says which form each feedback goes on."""
import base64

from tests.test_reports_migrations import _complete

API = "/api/v1"
PDF = b"%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF"


def _form(code="ANNEXURE-S4", pdf=PDF, name="Passenger feedback, AC coaches"):
    return dict(code=code, name=name, width=595.28, height=841.89,
                layout=dict(columns=[dict(label="Very Good", marks=3, x=330), dict(label="Satisfactory", marks=2, x=390),
                                     dict(label="Poor", marks=1, x=450), dict(label="Not attended", marks=0, x=510)],
                            rows=[dict(y=300), dict(y=320)], fields=[dict(key="pnr", x=100, y=150, w=120)], tick_size=12),
                **({"pdf": base64.b64encode(pdf).decode()} if pdf else {}))


def _station_bank(world):
    banks = world.client.get(f"{API}/feedback/question-banks", params={"division_id": str(world.a.id)},
                             headers=world.h("admin")).json()
    return next(b for b in banks if b["is_active"] and b["audience"] == "passenger")


def _bank_body(bank, **forms):
    return dict(division_id=bank["division_id"], audience=bank["audience"], name=bank["name"], scale_min=bank["scale_min"],
                scale_max=bank["scale_max"], option_labels=bank["option_labels"], option_scores=bank["option_scores"],
                questions=[{k: q[k] for k in ("id", "text_en", "text_hi", "applies_ac", "applies_non_ac", "applies_gen",
                                              "required", "psi_weight", "answer_type", "options")} for q in bank["questions"]],
                **forms)


def test_super_admin_keeps_the_forms(world):
    post = lambda body, who="sa": world.client.post(f"{API}/feedback/forms", headers=world.h(who), json=body)  # noqa: E731
    assert post(_form(), "admin").status_code == 403  # only Super Admin
    assert post(_form(pdf=None)).json()["error"]["code"] == "form_pdf_missing"
    assert post(_form(pdf=b"not a pdf")).json()["error"]["code"] == "form_pdf_invalid"
    bad = _form()
    bad["layout"]["columns"] = bad["layout"]["columns"][:1]
    assert post(bad).status_code == 422  # two answer columns at least

    r = post(_form())
    assert r.status_code == 201, r.text
    form = r.json()
    assert (form["code"], form["bank_count"], len(form["layout"]["rows"])) == ("ANNEXURE-S4", 0, 2)
    assert post(_form(code="annexure-s4")).status_code == 409  # codes are unique, whatever their case

    # any signed-in user lists them (the report prints on them) and gets the page as it was uploaded
    listed = world.client.get(f"{API}/feedback/forms", headers=world.h("manager")).json()
    assert [f["code"] for f in listed] == ["ANNEXURE-S4"] and "pdf" not in listed[0]
    page = world.client.get(f"{API}/feedback/forms/{form['id']}/page", headers=world.h("manager")).json()
    assert base64.b64decode(page["pdf"]) == PDF

    # an edit without a page keeps the page; with one, replaces it
    edited = _form(pdf=None, name="AC coaches (S4)")
    assert world.client.put(f"{API}/feedback/forms/{form['id']}", headers=world.h("sa"), json=edited).json()["name"] == "AC coaches (S4)"
    assert base64.b64decode(world.client.get(f"{API}/feedback/forms/{form['id']}/page", headers=world.h("sa")).json()["pdf"]) == PDF
    assert world.client.put(f"{API}/feedback/forms/{form['id']}", headers=world.h("admin"), json=edited).status_code == 403

    assert world.client.delete(f"{API}/feedback/forms/{form['id']}", headers=world.h("sa")).status_code == 204
    assert world.client.get(f"{API}/feedback/forms", headers=world.h("sa")).json() == []


def test_a_bank_prints_on_its_forms(world, fakes):
    ac = world.client.post(f"{API}/feedback/forms", headers=world.h("sa"), json=_form()).json()
    nac = world.client.post(f"{API}/feedback/forms", headers=world.h("sa"), json=_form(code="ANNEXURE-TS-13")).json()
    bank = _station_bank(world)
    r = world.client.put(f"{API}/feedback/question-banks/{bank['id']}", headers=world.h("admin"),
                         json=_bank_body(bank, form_ac_id=ac["id"], form_non_ac_id=nac["id"]))
    assert r.status_code == 200, r.text
    assert (r.json()["form_ac_id"], r.json()["form_non_ac_id"]) == (ac["id"], nac["id"])
    gone = _bank_body(bank, form_ac_id="00000000-0000-0000-0000-000000000001")
    assert world.client.put(f"{API}/feedback/question-banks/{bank['id']}", headers=world.h("admin"),
                            json=gone).json()["error"]["code"] == "form_not_found"
    counts = {f["code"]: f["bank_count"] for f in world.client.get(f"{API}/feedback/forms", headers=world.h("sa")).json()}
    assert counts == {"ANNEXURE-S4": 1, "ANNEXURE-TS-13": 1}
    # a form a bank prints on cannot be deleted
    assert world.client.delete(f"{API}/feedback/forms/{ac['id']}", headers=world.h("sa")).json()["error"]["code"] == "form_in_use"

    _complete(world, fakes, "1111111111", "9111111111", [5, 3])  # in B1, an AC coach
    sheet = world.client.get(f"{API}/reports/feedback-sheet", params={"journey_id": world.journey["id"]},
                             headers=world.h("manager")).json()
    [entry] = next(row for row in sheet["rows"] if row["coach_code"] == "B1")["days"]["1"]
    assert (entry["form_id"], entry["bank_id"]) == (ac["id"], bank["id"])

    # a bank sent without its forms (a copy read offline) keeps them; sent as none, the report draws its own
    kept = world.client.put(f"{API}/feedback/question-banks/{bank['id']}", headers=world.h("admin"), json=_bank_body(bank)).json()
    assert (kept["form_ac_id"], kept["form_non_ac_id"]) == (ac["id"], nac["id"])
    world.client.put(f"{API}/feedback/question-banks/{bank['id']}", headers=world.h("admin"),
                     json=_bank_body(bank, form_ac_id=None, form_non_ac_id=None))
    sheet = world.client.get(f"{API}/reports/feedback-sheet", params={"journey_id": world.journey["id"]},
                             headers=world.h("manager")).json()
    assert next(row for row in sheet["rows"] if row["coach_code"] == "B1")["days"]["1"][0]["form_id"] is None
