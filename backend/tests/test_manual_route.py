"""A train whose route and timetable are entered by hand (services/manual_route): the Ahmedabad Metro test route.
It must behave like a Train Master train -- choosable attendance stations, a route window from the stations' own
positions, closing times from the timetable -- and RailRadar must never overwrite it."""
import uuid
from datetime import time

from sqlalchemy import select

from app.models import Train
from app.services import manual_route, timetable
from app.timeutil import today_ist
from tests.factories import now_iso, upload

API = "/api/v1"
THALTEJ = {"latitude": 23.04975, "longitude": 72.51599}
DELHI = {"latitude": 28.6139, "longitude": 77.2090}


def _load(world, start=time(10, 0)):
    spec = manual_route.read_route(manual_route.bundled_routes()["ahmedabad_metro_thaltej_motera"])
    train, created = manual_route.load_route(world.db, world.a, spec, start)
    world.db.commit()
    return train, created


def _policy(world, **settings):
    """The division's policy with these settings. The missed grace is the longest there is, so a test that is
    not about the clock never finds its stations closed by the time of day it happens to run at."""
    current = world.client.get(f"{API}/divisions/{world.a.id}/policy", headers=world.h("admin")).json()
    r = world.client.put(f"{API}/divisions/{world.a.id}/policy", headers=world.h("admin"),
                         json={**current, "attendance_missed_grace_hours": 48, **settings})
    assert r.status_code == 200, r.text


def test_the_metro_route_loads_as_a_train_with_a_timetable(world):
    train, created = _load(world)
    assert created and train.train_no == "90001" and train.schedule_status == "manual"
    stops = sorted(train.stops, key=lambda s: s.seq)
    assert [s.station_code for s in stops][:2] == ["AMTHJ", "AMDDK"] and stops[-1].station_code == "AMMTR"
    assert stops[0].arrival is None and stops[0].departure == time(10, 0)
    assert stops[-1].arrival == time(10, 32) and stops[-1].departure is None
    assert train.route_stations[0] == {"code": "AMTHJ", "name": "Thaltej", "lat": 23.04975, "lon": 72.51599}
    assert [c.code for c in train.coaches] == ["C1", "C2", "C3"]
    # Loading again updates the same train (a new departure time), never a second one.
    again, created = _load(world, time(15, 30))
    assert not created and again.id == train.id and again.start_time == time(15, 30)
    assert len(world.db.scalars(select(Train).where(Train.train_no == "90001")).all()) == 1


def test_attendance_stations_windows_and_closing_times_come_from_the_manual_route(world):
    train, _ = _load(world)
    r = world.client.patch(f"{API}/trains/{train.id}", headers=world.h("manager"),
                           json={"attendance_station_count": 3, "attendance_station_codes": ["AMTHJ", "AMOHC", "AMMTR"]})
    assert r.status_code == 200, r.text
    _policy(world)
    journey = world.create_journey(staff=["jan"], train={"id": str(train.id)}, journey_date=today_ist())
    stages = journey["attendance_stages"]
    assert [s["station_code"] for s in stages] == ["AMTHJ", "AMOHC", "AMMTR"]
    # Each attendance closes when the train leaves the last station it stays open at.
    assert stages[0]["closes_time"] is not None and stages[0]["valid_until_code"] is not None
    # The window is built from the metro stations' own positions (they are not in the railway station list).
    assert stages[0]["window"]["path"][0][:2] == [23.04975, 72.51599]

    # The GPS check uses that window: an attendance at Thaltej is taken; one in Delhi is refused.
    def punch(where):
        body = dict(id=str(uuid.uuid4()), journey_id=journey["id"], employee_id=str(world.users["jan"].id), stage=1,
                    station_code="AMTHJ", device_timestamp=now_iso(), gps_accuracy_m=10, **where,
                    photo_media_id=upload(world.client, world.sup, world.a.id, "attendance_photo"))
        return world.client.post(f"{API}/attendance", headers=world.h("sup"), json=body)
    r = punch(DELHI)
    assert r.status_code == 422 and r.json()["error"]["code"] == "outside_route_window"
    assert punch(THALTEJ).status_code == 201


def test_railradar_never_overwrites_a_manual_route(world):
    train, _ = _load(world)
    assert train.id not in {t.id for t in timetable.due_trains(world.db, include_fresh=True)}
    r = world.client.post(f"{API}/trains/{train.id}/route", headers=world.h("manager"))
    assert r.status_code == 422 and r.json()["error"]["code"] == "manual_route"


def test_a_station_locks_once_the_train_has_passed_it(world):
    """Position, not only the timetable: once the fix is on a later station's stretch and off this one's, the
    stage is passed -- refused, and no longer holding up the next one."""
    train, _ = _load(world)
    world.client.patch(f"{API}/trains/{train.id}", headers=world.h("manager"),
                       json={"attendance_station_count": 3, "attendance_station_codes": ["AMTHJ", "AMOHC", "AMMTR"]})
    _policy(world, attendance_route_check="block", attendance_route_tolerance_km=0.3)
    journey = world.create_journey(staff=["jan"], train={"id": str(train.id)}, journey_date=today_ist())
    usmanpura = {"latitude": 23.04591, "longitude": 72.56493}   # on Old High Court's stretch, past Thaltej's

    def punch(stage, code, where):
        body = dict(id=str(uuid.uuid4()), journey_id=journey["id"], employee_id=str(world.users["jan"].id), stage=stage,
                    station_code=code, device_timestamp=now_iso(), gps_accuracy_m=10, **where,
                    photo_media_id=upload(world.client, world.sup, world.a.id, "attendance_photo"))
        return world.client.post(f"{API}/attendance", headers=world.h("sup"), json=body)
    r = punch(1, "AMTHJ", usmanpura)
    assert r.status_code == 422 and r.json()["error"]["code"] == "stage_passed"
    r = punch(2, "AMOHC", usmanpura)                              # Thaltej never marked: passed, so not required
    assert r.status_code == 201, r.text


def test_locked_by_position_the_clock_never_misses_a_station(world):
    """With the division locking attendance by position, a journey whose timetable has long passed still opens
    station by station as the train gets there; stations ahead stay locked until then."""
    train, _ = _load(world, start=time(0, 0))
    world.client.patch(f"{API}/trains/{train.id}", headers=world.h("manager"),
                       json={"attendance_station_count": 3, "attendance_station_codes": ["AMTHJ", "AMOHC", "AMMTR"]})
    current = world.client.get(f"{API}/divisions/{world.a.id}/policy", headers=world.h("admin")).json()
    r = world.client.put(f"{API}/divisions/{world.a.id}/policy", headers=world.h("admin"), json={
        **current, "attendance_route_check": "block", "attendance_route_tolerance_km": 0.3,
        "attendance_missed_grace_hours": 0, "attendance_lock_by": "position"})
    assert r.status_code == 200, r.text
    journey = world.create_journey(staff=["jan"], train={"id": str(train.id)}, journey_date=today_ist())
    status = world.client.get(f"{API}/attendance/journeys/{journey['id']}/status", headers=world.h("sup"))
    assert status.status_code == 200, status.text
    assert [c["status"] for c in status.json()[0]["stages"]] == ["next", "locked", "locked"]

    def punch(stage, code, where):
        body = dict(id=str(uuid.uuid4()), journey_id=journey["id"], employee_id=str(world.users["jan"].id), stage=stage,
                    station_code=code, device_timestamp=now_iso(), gps_accuracy_m=10, **where,
                    photo_media_id=upload(world.client, world.sup, world.a.id, "attendance_photo"))
        return world.client.post(f"{API}/attendance", headers=world.h("sup"), json=body)
    r = punch(3, "AMMTR", THALTEJ)
    assert r.status_code == 422 and r.json()["error"]["code"] == "stage_not_reached", r.text
    r = punch(1, "AMTHJ", THALTEJ)                                # long past by the clock, open by position
    assert r.status_code == 201, r.text


def test_the_metro_route_brings_its_return_train(world):
    """The same stations back to Thaltej, as a train of its own linked as the return: Direction 2 of the
    timetable, and the leg a journey of 90001 comes back on."""
    train, _ = _load(world, start=time(11, 15))
    back = train.return_train
    assert back is not None and back.train_no == "90002" and back.schedule_status == "manual"
    stops = sorted(back.stops, key=lambda s: s.seq)
    assert stops[0].station_code == "AMMTR" and stops[-1].station_code == "AMTHJ"
    assert back.start_time == time(12, 2) and back.end_time == time(12, 34)    # 15 minutes after 11:47
    assert stops[-1].distance_km == train.distance_km
    timetable = world.client.get(f"{API}/trains/{train.id}/timetable", headers=world.h("manager"))
    assert timetable.status_code == 200, timetable.text
    assert timetable.json()["inbound"]["train_no"] == "90002"
    assert timetable.json()["inbound"]["origin_code"] == "AMMTR"
    # Loading again keeps the one return train, at the time asked for.
    spec = manual_route.read_route(manual_route.bundled_routes()["ahmedabad_metro_thaltej_motera"])
    again, _ = manual_route.load_route(world.db, world.a, spec, time(11, 15), return_start=time(13, 0))
    world.db.commit()
    assert again.return_train.id == back.id and back.start_time == time(13, 0)
    assert len(world.db.scalars(select(Train).where(Train.train_no == "90002")).all()) == 1
