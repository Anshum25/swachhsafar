"""Every report takes the Reports page's Journey filter: one journey only, reported whole whatever the dates."""
from tests.test_complaints_inventory import complain, masters  # noqa: F401  (fixture)

API = "/api/v1"


def test_reports_narrow_to_one_journey(world, masters):  # noqa: F811
    dep, main, sub = masters
    assert complain(world, main, sub).status_code == 201
    other = world.create_journey(staff=["jan2"], train=world.create_train(train_no="12002"))
    day = world.journey["journey_date"]
    q = dict(date_from=day, date_to=day, division_id=str(world.a.id))
    get = lambda path, **extra: world.client.get(f"{API}/reports/{path}", headers=world.h("manager"), params={**q, **extra})  # noqa: E731

    every = get("inspections")
    assert every.status_code == 200, every.text
    assert {r["journey_id"] for r in every.json()} >= {world.journey["id"], other["id"]}
    assert {r["journey_id"] for r in get("inspections", journey_id=other["id"]).json()} == {other["id"]}
    assert {r["journey_id"] for r in get("inspections", coach_wise=True, journey_id=other["id"]).json()} == {other["id"]}

    assert get("complaints").json()["total"] == 1
    assert get("complaints", journey_id=other["id"]).json()["total"] == 0
    # A journey picked is reported whole: a period that misses its complaint still counts it.
    away = dict(date_from="2020-01-01", date_to="2020-01-02")
    assert get("complaints", **away).json()["total"] == 0
    assert get("complaints", **away, journey_id=world.journey["id"]).json()["total"] == 1

    for path in ("psi", "psi/questions", "feedback-verification"):
        r = get(path, journey_id=other["id"])
        assert r.status_code == 200, (path, r.text)

    trains = get("timetable-sync", journey_id=other["id"]).json()["trains"]
    assert [t["train_no"] for t in trains] == ["12002"]
