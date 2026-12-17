"""Masters > Feedback forms: an office's four paper forms (header and footer words) and the stations each is
assigned to (0073)."""

API = "/api/v1"


def _modules(world, *, forms: bool):
    mods = [m for m in world.client.get(f"{API}/clients/{world.a.client_id}", headers=world.h("sa")).json()["enabled_modules"]
            if m != "feedback_forms"]
    r = world.client.put(f"{API}/clients/{world.a.client_id}/modules", headers=world.h("sa"),
                         json={"enabled_modules": [*mods, *(["feedback_forms"] if forms else [])]})
    assert r.status_code == 200, r.text


def test_the_office_words_its_forms_and_picks_its_smc_stations(world):
    _modules(world, forms=True)
    url = f"{API}/clients/{world.a.client_id}/feedback-forms"
    blank = world.client.get(url, headers=world.h("sup")).json()  # anyone working in the office reads them
    assert blank["smc_division_ids"] == [] and blank["ac"]["title"] is None and blank["smc"]["details"] is None
    # AC, Non-AC and Vande Bharat start in every station
    assert blank["ac_division_ids"] is None and blank["nac_division_ids"] is None and blank["vb_train_ids"] is None
    blank.pop("bank_trains")  # read only: the trains the Vande Bharat form can be given
    body = {**blank, "ac": {**blank["ac"], "title": "FEEDBACK FORM - AC COACHES", "footer": "Durg OBHS", "scores_label": "Scores"},
            "smc": {**blank["smc"], "subtitle": "MUMBAI CENTRAL DIVISION-MECHANICAL/Re-M137",
                    "details": [{"label": "Passenger Name", "field": "passenger_name"}, {"label": "P.N.R. No.", "field": "pnr"}]},
            "smc_division_ids": [str(world.a.id)], "vb_train_ids": [], "ac_division_ids": [str(world.a.id)]}
    assert world.client.put(url, headers=world.h("sup"), json=body).status_code == 403  # no report header right
    r = world.client.put(url, headers=world.h("admin"), json=body)
    assert r.status_code == 200, r.text
    got = world.client.get(url, headers=world.h("sup")).json()
    assert got["ac"]["title"] == "FEEDBACK FORM - AC COACHES" and got["ac"]["intro"] is None
    assert got["ac"]["scores_label"] == "Scores" and got["ac"]["psi_label"] is None
    assert got["smc"]["details"][1] == {"label": "P.N.R. No.", "field": "pnr"}
    assert got["smc_division_ids"] == [str(world.a.id)]
    assert got["ac_division_ids"] == [str(world.a.id)] and got["vb_train_ids"] == [] and got["nac_division_ids"] is None


def test_smc_stations_logos_and_the_module_are_checked(world):
    import uuid

    _modules(world, forms=True)
    url = f"{API}/clients/{world.a.client_id}/feedback-forms"
    blank = world.client.get(url, headers=world.h("admin")).json()
    blank.pop("bank_trains")
    r = world.client.put(url, headers=world.h("admin"), json={**blank, "smc_division_ids": [str(uuid.uuid4())]})
    assert r.status_code == 422 and r.json()["error"]["code"] == "division_not_in_office"
    r = world.client.put(url, headers=world.h("admin"), json={**blank, "nac_division_ids": [str(uuid.uuid4())]})
    assert r.status_code == 422 and r.json()["error"]["code"] == "division_not_in_office"
    r = world.client.put(url, headers=world.h("admin"), json={**blank, "vb_train_ids": [str(uuid.uuid4())]})
    assert r.status_code == 422 and r.json()["error"]["code"] == "train_not_in_office"
    bad_logo = {**blank, "smc": {**blank["smc"], "logo": "data:text/html;base64,PHNjcmlwdD4="}}
    assert world.client.put(url, headers=world.h("admin"), json=bad_logo).status_code == 422
    good_logo = {**blank, "smc": {**blank["smc"], "logo": "data:image/png;base64,iVBORw0KGgo="}}
    assert world.client.put(url, headers=world.h("admin"), json=good_logo).status_code == 200
    _modules(world, forms=False)
    r = world.client.put(url, headers=world.h("admin"), json=blank)
    assert r.status_code == 403 and r.json()["error"]["code"] == "module_disabled"


def test_the_vande_bharat_form_is_given_to_trains_with_their_own_bank(world):
    _modules(world, forms=True)
    url = f"{API}/clients/{world.a.client_id}/feedback-forms"
    blank = world.client.get(url, headers=world.h("admin")).json()
    assert blank["bank_trains"] == []  # no train has its own bank yet
    r = world.client.put(f"{API}/trains/{world.train['id']}/question-banks/passenger", headers=world.h("admin"),
                         json=dict(audience="passenger", name="TS-12", option_labels=["Poor", "Good", "Excellent"],
                                   questions=[dict(text_en="Cleaning of toilets")]))
    assert r.status_code == 200, r.text
    got = world.client.get(url, headers=world.h("sup")).json()
    assert [(t["id"], t["division_id"], t["own_bank"]) for t in got["bank_trains"]] == [(world.train["id"], str(world.a.id), True)]
    body = {k: v for k, v in got.items() if k != "bank_trains"}
    r = world.client.put(url, headers=world.h("admin"), json={**body, "vb_train_ids": [world.train["id"]]})
    assert r.status_code == 200, r.text
    assert r.json()["vb_train_ids"] == [world.train["id"]]
    # the feedback sheet names the journey's trains, so the report can tell which feedback goes on the form
    sheet = world.client.get(f"{API}/reports/feedback-sheet", headers=world.h("admin"), params=dict(journey_id=world.journey["id"]))
    assert sheet.status_code == 200, sheet.text
    assert sheet.json()["train_id"] == world.train["id"] and "linked_train_id" in sheet.json()


def test_the_forms_page_has_its_own_right_apart_from_the_report_and_the_header(world):
    """feedback_forms.manage (0074) saves the forms; the report header right alone no longer does."""
    _modules(world, forms=True)
    url = f"{API}/clients/{world.a.client_id}/feedback-forms"
    body = world.client.get(url, headers=world.h("admin")).json()
    body.pop("bank_trains")

    def grant(code, effect):
        r = world.client.put(f"{API}/permissions/grants", headers=world.h("sa"),
                             json=dict(role_id=3, permission_code=code, division_id=str(world.a.id), effect=effect))
        assert r.status_code == 200, r.text

    grant("report_header.manage", "allow")
    grant("reports.feedback_forms", "allow")
    assert world.client.put(url, headers=world.h("manager"), json=body).status_code == 403
    grant("feedback_forms.manage", "allow")
    assert world.client.put(url, headers=world.h("manager"), json=body).status_code == 200
    me = world.client.get(f"{API}/auth/me", headers=world.h("manager")).json()["divisions"][str(world.a.id)]
    assert "feedback_forms.manage" in me
    grant("feedback_forms.manage", "deny")
    grant("report_header.manage", "deny")
    assert world.client.put(url, headers=world.h("admin"), json=body).status_code == 200  # Admin keeps it by default
