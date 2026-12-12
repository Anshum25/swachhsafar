"""Masters > Feedback forms: an office's four paper forms (header and footer words) and its SMC stations (0073)."""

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
    body = {**blank, "ac": {**blank["ac"], "title": "FEEDBACK FORM - AC COACHES", "footer": "Durg OBHS"},
            "smc": {**blank["smc"], "subtitle": "MUMBAI CENTRAL DIVISION-MECHANICAL/Re-M137",
                    "details": [{"label": "Passenger Name", "field": "passenger_name"}, {"label": "P.N.R. No.", "field": "pnr"}]},
            "smc_division_ids": [str(world.a.id)]}
    assert world.client.put(url, headers=world.h("sup"), json=body).status_code == 403  # no report header right
    r = world.client.put(url, headers=world.h("admin"), json=body)
    assert r.status_code == 200, r.text
    got = world.client.get(url, headers=world.h("sup")).json()
    assert got["ac"]["title"] == "FEEDBACK FORM - AC COACHES" and got["ac"]["intro"] is None
    assert got["smc"]["details"][1] == {"label": "P.N.R. No.", "field": "pnr"}
    assert got["smc_division_ids"] == [str(world.a.id)]


def test_smc_stations_logos_and_the_module_are_checked(world):
    import uuid

    _modules(world, forms=True)
    url = f"{API}/clients/{world.a.client_id}/feedback-forms"
    blank = world.client.get(url, headers=world.h("admin")).json()
    r = world.client.put(url, headers=world.h("admin"), json={**blank, "smc_division_ids": [str(uuid.uuid4())]})
    assert r.status_code == 422 and r.json()["error"]["code"] == "division_not_in_office"
    bad_logo = {**blank, "smc": {**blank["smc"], "logo": "data:text/html;base64,PHNjcmlwdD4="}}
    assert world.client.put(url, headers=world.h("admin"), json=bad_logo).status_code == 422
    good_logo = {**blank, "smc": {**blank["smc"], "logo": "data:image/png;base64,iVBORw0KGgo="}}
    assert world.client.put(url, headers=world.h("admin"), json=good_logo).status_code == 200
    _modules(world, forms=False)
    r = world.client.put(url, headers=world.h("admin"), json=blank)
    assert r.status_code == 403 and r.json()["error"]["code"] == "module_disabled"
