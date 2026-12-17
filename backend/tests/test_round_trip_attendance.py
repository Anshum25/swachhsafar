"""Attendance over the whole round trip (services/trains.attendance_plan): stations going out with the train and
coming back with its return train, numbered through, each tagged with its leg. A station on both legs --
Thaltej at the start and at the end -- is judged only on the leg the train is on, and the going leg ends when its
last station is taken or the return train leaves. On the Ahmedabad Metro test route (services/manual_route):
90001 Thaltej -> Motera Stadium and its return 90002 Motera Stadium -> Thaltej."""
import uuid
from datetime import time, timedelta

from app.services import manual_route
from app.timeutil import today_ist
from tests.factories import now_iso, upload

API = "/api/v1"
THALTEJ = {"latitude": 23.04975, "longitude": 72.51599}
MOTERA = {"latitude": 23.09679, "longitude": 72.59667}


def _round_trip(world, start=time(10, 0), return_start=None, back_days=1, **policy):
    """A journey leaving today and coming back `back_days` later: tomorrow by default, so no test finds its
    going stations closed by the time of day it happens to run at."""
    spec = manual_route.read_route(manual_route.bundled_routes()["ahmedabad_metro_thaltej_motera"])
    train, _ = manual_route.load_route(world.db, world.a, spec, start, return_start=return_start)
    world.db.commit()
    r = world.client.patch(f"{API}/trains/{train.id}", headers=world.h("manager"), json={
        "attendance_station_count": 4, "attendance_station_codes": ["AMTHJ", "AMMTR"],
        "attendance_return_station_codes": ["AMMTR", "AMTHJ"]})
    assert r.status_code == 200, r.text
    current = world.client.get(f"{API}/divisions/{world.a.id}/policy", headers=world.h("admin")).json()
    r = world.client.put(f"{API}/divisions/{world.a.id}/policy", headers=world.h("admin"), json={
        **current, "attendance_route_check": "block", "attendance_route_tolerance_km": 0.5,
        "attendance_missed_grace_hours": 48, **policy})
    assert r.status_code == 200, r.text
    journey = world.create_journey(staff=["jan"], train={"id": str(train.id)}, journey_date=today_ist(),
                                   linked_train_id=str(train.return_train.id), linked_journey_date=str(today_ist() + timedelta(days=back_days)))
    return train, journey


def _punch(world, journey, stage, code, where):
    body = dict(id=str(uuid.uuid4()), journey_id=journey["id"], employee_id=str(world.users["jan"].id), stage=stage,
                station_code=code, device_timestamp=now_iso(), gps_accuracy_m=10, **where,
                photo_media_id=upload(world.client, world.sup, world.a.id, "attendance_photo"))
    return world.client.post(f"{API}/attendance", headers=world.h("sup"), json=body)


def _cells(world, journey):
    r = world.client.get(f"{API}/attendance/journeys/{journey['id']}/status", headers=world.h("sup"))
    assert r.status_code == 200, r.text
    jan = next(row for row in r.json() if row["employee_id"] == str(world.users["jan"].id))
    return [c["status"] for c in jan["stages"]]


def test_the_plan_covers_the_way_back(world):
    train, journey = _round_trip(world)
    stages = journey["attendance_stages"]
    assert [(s["stage"], s["station_code"], s["leg"]) for s in stages] == [
        (1, "AMTHJ", 1), (2, "AMMTR", 1), (3, "AMMTR", 2), (4, "AMTHJ", 2)]
    # The way back is read from the return train: its route and its timetable.
    assert stages[2]["window"]["from_code"] == "AMMTR" and stages[3]["window"]["to_code"] == "AMTHJ"
    assert stages[3]["closes_time"] == train.return_train.end_time.strftime("%H:%M")
    # The going stations end when the return train leaves.
    assert stages[0]["leg_ends_time"] == train.return_train.start_time.strftime("%H:%M")
    # The count is the whole trip: going and coming back together.
    r = world.client.patch(f"{API}/trains/{train.id}", headers=world.h("manager"), json={
        "attendance_station_count": 3, "attendance_station_codes": ["AMTHJ", "AMMTR"],
        "attendance_return_station_codes": ["AMMTR", "AMTHJ"]})
    assert r.status_code == 422 and r.json()["error"]["code"] == "attendance_count_mismatch"
    r = world.client.get(f"{API}/trains/{train.id}", headers=world.h("manager")).json()
    assert r["attendance_return_station_codes"] == ["AMMTR", "AMTHJ"]
    assert r["return_route_stations"][0]["code"] == "AMMTR"


def test_the_same_station_is_judged_only_on_the_leg_the_train_is_on(world):
    """By position: at Thaltej going out, the Thaltej of the way back neither opens nor passes the first stage."""
    _, journey = _round_trip(world, attendance_lock_by="position")
    assert _cells(world, journey) == ["next", "locked", "locked", "locked"]
    r = _punch(world, journey, 4, "AMTHJ", THALTEJ)                   # the way back's Thaltej: not yet
    assert r.status_code == 422, r.text
    assert _punch(world, journey, 1, "AMTHJ", THALTEJ).status_code == 201
    r = _punch(world, journey, 3, "AMMTR", MOTERA)                    # Motera of the way back: going first
    assert r.status_code == 422, r.text
    assert _punch(world, journey, 2, "AMMTR", MOTERA).status_code == 201
    # The going leg is done: now the way back opens, from Motera.
    assert _cells(world, journey) == ["taken", "taken", "next", "locked"]
    r = _punch(world, journey, 3, "AMMTR", MOTERA)
    assert r.status_code == 201, r.text
    assert _punch(world, journey, 4, "AMTHJ", THALTEJ).status_code == 201


def test_once_the_return_train_leaves_the_going_stations_are_missed(world):
    """A destination nobody marked does not keep the whole way back locked."""
    _, journey = _round_trip(world, start=time(0, 0), return_start=time(0, 1), back_days=0,
                             attendance_lock_by="position")
    assert _cells(world, journey) == ["missed", "missed", "next", "locked"]
    assert _punch(world, journey, 3, "AMMTR", MOTERA).status_code == 201


def test_the_way_back_has_its_own_windows(world):
    """Train Master's "valid until" on the way back: read along the return train's route, carried by the leg 2 stages."""
    train, _ = _round_trip(world)
    codes = {"attendance_station_count": 4, "attendance_station_codes": ["AMTHJ", "AMMTR"],
             "attendance_return_station_codes": ["AMMTR", "AMTHJ"]}
    r = world.client.patch(f"{API}/trains/{train.id}", headers=world.h("manager"), json={
        **codes, "attendance_return_valid_until": {"ammtr": "amrnp"}})
    assert r.status_code == 200, r.text
    assert r.json()["attendance_return_valid_until"] == {"AMMTR": "AMRNP"}
    journey = world.create_journey(staff=["jan"], train={"id": str(train.id)}, journey_date=today_ist() + timedelta(days=2),
                                   linked_train_id=str(train.return_train.id), linked_journey_date=str(today_ist() + timedelta(days=3)))
    stages = journey["attendance_stages"]
    assert (stages[2]["valid_until_code"], stages[2]["window"]["to_code"]) == ("AMRNP", "AMRNP")
    assert stages[3]["valid_until_code"] == "AMTHJ"
    # Not on the return route past the next return station: refused.
    r = world.client.patch(f"{API}/trains/{train.id}", headers=world.h("manager"), json={
        **codes, "attendance_return_valid_until": {"AMTHJ": "AMSBM"}})
    assert r.status_code == 422 and r.json()["error"]["code"] == "valid_until_out_of_range"
    r = world.client.patch(f"{API}/trains/{train.id}", headers=world.h("manager"), json={
        **codes, "attendance_return_valid_until": {"AMDDK": "AMTHJ"}})
    assert r.status_code == 422 and r.json()["error"]["code"] == "valid_until_unknown_station"
    # No stations on the way back: no windows either.
    r = world.client.patch(f"{API}/trains/{train.id}", headers=world.h("manager"), json={
        "attendance_station_count": 2, "attendance_station_codes": ["AMTHJ", "AMMTR"], "attendance_return_station_codes": None})
    assert r.status_code == 200 and r.json()["attendance_return_valid_until"] is None


def test_a_division_can_keep_the_going_stations_open_after_the_return_train_leaves(world):
    """attendance_return_closes_going off (a timetable change sent the return train out early): the two legs are
    judged apart. The going stations stay open to their own time and grace, a return station marked does not close
    the destination, and the way back does not wait for it."""
    _, journey = _round_trip(world, start=time(0, 0), return_start=time(0, 1), back_days=0,
                             attendance_return_closes_going=False)
    assert _cells(world, journey) == ["next", "locked", "next", "locked"]
    assert _punch(world, journey, 1, "AMTHJ", THALTEJ).status_code == 201
    r = _punch(world, journey, 3, "AMMTR", MOTERA)                    # the way back first: it does not wait
    assert r.status_code == 201, r.text
    assert _cells(world, journey) == ["taken", "next", "taken", "next"]
    r = _punch(world, journey, 2, "AMMTR", MOTERA)                    # the destination, after a return station
    assert r.status_code == 201, r.text
    assert _cells(world, journey) == ["taken", "taken", "taken", "next"]


def test_by_default_the_return_train_closes_the_going_stations(world):
    _, journey = _round_trip(world, start=time(0, 0), return_start=time(0, 1), back_days=0)
    assert _cells(world, journey) == ["missed", "missed", "next", "locked"]
    r = _punch(world, journey, 2, "AMMTR", MOTERA)
    assert r.status_code == 422 and r.json()["error"]["code"] == "stage_missed"
