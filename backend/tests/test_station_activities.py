"""Station activities (garbage collection, carriage watering).

Phase 1: migration 0032, the catalog and the schema's constraints.
Phase 2: the Train Master API, journey tasks (both directions, follow-then-freeze), the station_activity.create
sync handler, the /sync/changes keys and the station-wise report."""

import json
import uuid
from datetime import datetime, time, timedelta, timezone

import pytest
from sqlalchemy import create_engine, func, inspect, select
from sqlalchemy.exc import IntegrityError

from app.config import get_settings
from app.errors import Forbidden
from app.models import (
    ActivityType,
    AuditLog,
    Client,
    Journey,
    JourneyStationTask,
    JourneyStatus,
    LocationStatus,
    MediaKind,
    MediaObject,
    PermissionEffect,
    RoleId,
    RolePermission,
    StationActivityPhoto,
    StationActivityRecord,
    Train,
    TrainActivity,
    TrainActivityStation,
    TrainStop,
)
from app.security.principal import resolve_principal
from app.services import feedback_plan
from app.services import station_activities as svc
from app.services.media import RULES
from app.timeutil import today_ist, utcnow
from tests.conftest import run_migrations
from tests.factories import JPEG, auth, make_client, make_division, make_user, now_iso, upload

NEW_CODES = ("garbage.config.manage", "garbage.submit", "garbage.read",
             "watering.config.manage", "watering.submit", "watering.read")
# The role grants approved for these modules (Phase 0).
APPROVED = {
    RoleId.SUPER_ADMIN: set(NEW_CODES),
    RoleId.ADMIN: set(NEW_CODES),
    RoleId.MANAGER: {"garbage.config.manage", "garbage.read", "watering.config.manage", "watering.read"},
    RoleId.SUPERVISOR: {"garbage.submit", "garbage.read", "watering.submit", "watering.read"},
    RoleId.JANITOR: {"garbage.submit", "garbage.read", "watering.submit", "watering.read"},
    RoleId.CONTRACTOR: {"garbage.read", "watering.read"},
}


# =========================================================================================================
# Phase 1: rights, modules and the schema
# =========================================================================================================


def test_every_role_holds_the_approved_station_activity_rights(db):
    division = make_division(db, "SA1")
    for role, expected in APPROVED.items():
        user = make_user(db, division, role, f"sa-{role.name.lower()}")
        held = {c for c in resolve_principal(db, user).permissions_in(division.id) if c.split(".")[0] in {"garbage", "watering"}}
        assert held == expected, role.name


def test_an_office_without_the_module_holds_none_of_its_rights(db):
    office = make_client(db, "OFF-SA2", enabled_modules=["attendance", "watering"])
    division = make_division(db, "SA2", office)
    janitor = make_user(db, division, RoleId.JANITOR, "sa-jan")
    p = resolve_principal(db, janitor)
    assert {"watering.submit", "watering.read"} <= p.permissions_in(division.id)
    assert not {"garbage.submit", "garbage.read"} & p.permissions_in(division.id)
    with pytest.raises(Forbidden) as exc:
        p.require("garbage.submit", division.id)
    assert exc.value.code == "module_disabled"


def test_each_activity_has_its_own_photo_kind_read_under_its_own_permission():
    assert RULES[MediaKind.GARBAGE_PHOTO].read_permission == "garbage.read"
    assert RULES[MediaKind.WATERING_PHOTO].read_permission == "watering.read"
    assert all(t.startswith("image/") for t in RULES[MediaKind.GARBAGE_PHOTO].types | RULES[MediaKind.WATERING_PHOTO].types)


def _journey(db):
    division = make_division(db, "SA3")
    train = Train(division_id=division.id, train_no="12951", name="Rajdhani", duration_days=1, operational_days=2)
    db.add(train)
    db.flush()
    today = today_ist()
    journey = Journey(division_id=division.id, train_id=train.id, journey_date=today, linked_journey_date=today + timedelta(days=1),
                      end_date=today + timedelta(days=1), duration_days=1, operational_days=2, daywise=False,
                      inspection_rounds_per_day=1, before_inspection_enabled=False, after_inspection_enabled=True)
    db.add(journey)
    db.commit()
    return division, train, journey, make_user(db, division, RoleId.JANITOR, "sa3-jan")


def _new_task(journey, train, **kw):
    return JourneyStationTask(journey_id=journey.id, activity_type=kw.pop("activity_type", ActivityType.GARBAGE),
                              direction=kw.pop("direction", 1), train_id=train.id, train_no=train.train_no,
                              station_code=kw.pop("station_code", "BRC"), seq=kw.pop("seq", 1), **kw)


def _new_record(division, journey, task, user, **kw):
    fields = dict(id=uuid.uuid4(), division_id=division.id, journey_id=journey.id, task_id=task.id,
                  activity_type=task.activity_type, station_code=task.station_code, device_timestamp=utcnow(),
                  latitude=22.31, longitude=73.18, location_status=LocationStatus.OK, created_by_id=user.id, payload_hash="0" * 64)
    fields.update(kw)
    return StationActivityRecord(**fields)


def test_one_configuration_per_train_and_activity(db):
    _, train, _, _ = _journey(db)
    db.add_all([TrainActivity(train_id=train.id, activity_type=ActivityType.GARBAGE, enabled=True),
                TrainActivity(train_id=train.id, activity_type=ActivityType.WATERING)])
    db.commit()
    db.add(TrainActivity(train_id=train.id, activity_type=ActivityType.GARBAGE))
    with pytest.raises(IntegrityError):
        db.commit()


def test_a_station_is_one_task_per_activity_and_direction(db):
    _, train, journey, _ = _journey(db)
    db.add_all([_new_task(journey, train), _new_task(journey, train, direction=2),
                _new_task(journey, train, activity_type=ActivityType.WATERING)])
    db.commit()
    db.add(_new_task(journey, train))
    with pytest.raises(IntegrityError):
        db.commit()


def test_a_record_has_coordinates_exactly_when_a_fix_was_taken(db):
    division, train, journey, user = _journey(db)
    task = _new_task(journey, train)
    db.add(task)
    db.commit()
    db.add(_new_record(division, journey, task, user, location_status=LocationStatus.DENIED, latitude=None, longitude=None))
    db.commit()
    db.add(_new_record(division, journey, task, user, latitude=None, longitude=None))
    with pytest.raises(IntegrityError):
        db.commit()
    db.rollback()
    db.add(_new_record(division, journey, task, user, location_status=LocationStatus.UNAVAILABLE))
    with pytest.raises(IntegrityError):
        db.commit()


def test_a_record_holds_up_to_five_photos_each_used_once(db):
    division, train, journey, user = _journey(db)
    task = _new_task(journey, train)
    db.add(task)
    db.commit()

    def photo():
        m = MediaObject(id=uuid.uuid4(), division_id=division.id, owner_id=user.id, journey_id=journey.id, kind=MediaKind.GARBAGE_PHOTO,
                        declared_content_type="image/jpeg", declared_size_bytes=10, sha256="a" * 64)
        db.add(m)
        return m

    record = _new_record(division, journey, task, user)
    db.add(record)
    media = [photo() for _ in range(6)]
    db.flush()
    record.photos = [StationActivityPhoto(media_id=m.id, position=i) for i, m in enumerate(media[:5], 1)]
    db.commit()
    db.refresh(record)
    assert record.photo_media_ids == [m.id for m in media[:5]]
    db.add(StationActivityPhoto(record_id=record.id, media_id=media[5].id, position=6))
    with pytest.raises(IntegrityError):
        db.commit()
    db.rollback()
    other = _new_record(division, journey, task, user)
    db.add(other)
    db.flush()
    db.add(StationActivityPhoto(record_id=other.id, media_id=media[0].id, position=1))  # already another record's
    with pytest.raises(IntegrityError):
        db.commit()


def test_0032_seeds_rights_and_modules_on_a_database_from_before_it(pg):
    """Production was migrated before these permissions existed. A fresh database already has them from 0002's
    import of the live catalog, so they are removed first, as test_0011 does, to exercise 0032's own seeding."""
    server, url_for = pg
    server.psql("DROP DATABASE IF EXISTS swachh_pre0032 WITH (FORCE);")
    server.psql("CREATE DATABASE swachh_pre0032;")
    url = url_for("swachh_pre0032")
    run_migrations(url, "0031")
    engine = create_engine(url)
    codes = "(" + ", ".join(f"'{c}'" for c in NEW_CODES) + ")"
    with engine.begin() as conn:
        conn.exec_driver_sql(f"DELETE FROM role_permissions WHERE permission_code IN {codes}")
        conn.exec_driver_sql(f"DELETE FROM permissions WHERE code IN {codes}")
        conn.exec_driver_sql("INSERT INTO clients (id, office_id, name, enabled_modules) VALUES "
                             f"('{uuid.uuid4()}', 'OFF-A', 'A', '[\"attendance\", \"reports\"]'), "
                             f"('{uuid.uuid4()}', 'OFF-B', 'B', '[\"garbage\"]')")

    run_migrations(url, "0032")

    with engine.connect() as conn:
        grants = set(conn.exec_driver_sql(
            "SELECT role_id, permission_code FROM role_permissions "
            f"WHERE division_id IS NULL AND permission_code IN {codes} AND created_at IS NOT NULL").all())
        modules = dict(conn.exec_driver_sql("SELECT office_id, enabled_modules FROM clients").all())
        tables = set(inspect(conn).get_table_names())
    assert grants == {(int(role), code) for role, held in APPROVED.items() for code in held}
    assert modules == {"OFF-A": ["attendance", "reports", "garbage", "watering"], "OFF-B": ["garbage", "watering"]}
    assert {"train_activities", "train_activity_stations", "journey_station_tasks", "station_activity_records",
            "station_activity_photos"} <= tables

    run_migrations(url, "0031", "downgrade")
    with engine.connect() as conn:
        assert conn.exec_driver_sql(f"SELECT count(*) FROM permissions WHERE code IN {codes}").scalar() == 0
        assert conn.exec_driver_sql(f"SELECT count(*) FROM role_permissions WHERE permission_code IN {codes}").scalar() == 0
        modules = {k: json.loads(v) if isinstance(v, str) else v
                   for k, v in conn.exec_driver_sql("SELECT office_id, enabled_modules FROM clients").all()}
        assert "station_activity_records" not in inspect(conn).get_table_names()
    assert modules == {"OFF-A": ["attendance", "reports"], "OFF-B": []}

    run_migrations(url)  # and up again, to head
    with engine.connect() as conn:
        assert conn.exec_driver_sql(f"SELECT count(*) FROM permissions WHERE code IN {codes}").scalar() == len(NEW_CODES)
    engine.dispose()


# =========================================================================================================
# Phase 2: Train Master API, journey tasks, the sync handler, the pull and the report
# =========================================================================================================

API = "/api/v1"
OUT_ROUTE = [("ADI", "Ahmedabad Jn", None, time(6, 0)), ("ND", "Nadiad Jn", time(6, 40), time(6, 42)),
             ("BRC", "Vadodara Jn", time(7, 30), time(7, 35)), ("BCT", "Mumbai Central", time(12, 0), None)]
BACK_ROUTE = [("BCT", "Mumbai Central", None, time(15, 0)), ("BRC", "Vadodara Jn", time(19, 0), time(19, 5)),
              ("ND", "Nadiad Jn", time(19, 50), time(19, 52)), ("ADI", "Ahmedabad Jn", time(20, 40), None)]
NEAR_BRC = dict(latitude=22.3109, longitude=73.1813)  # a few dozen metres from Vadodara (station_locations.json)
FAR = dict(latitude=28.6139, longitude=77.2090)       # New Delhi, ~800 km from Vadodara


def _count(db, model) -> int:
    db.rollback()  # a fresh read: on SQLite an open transaction keeps reading its old snapshot
    return db.scalar(select(func.count()).select_from(model))


def _fresh(db, model, id_):
    """The row as the API left it (ends the test session's snapshot first; see _count)."""
    db.rollback()
    return db.get(model, uuid.UUID(str(id_)))


def _set_route(db, train_id, route):
    train = db.get(Train, uuid.UUID(str(train_id)))
    train.route_stations = [dict(code=c, name=n) for c, n, _, _ in route]
    train.stops = [TrainStop(seq=i, station_code=c, station_name=n, arrival=a, departure=d, arrival_day=1 if a else None,
                             departure_day=1 if d else None) for i, (c, n, a, d) in enumerate(route, 1)]
    db.commit()


def _put(world, train_id, activity, stations, *, enabled=True, remarks_required=False, by="admin"):
    r = world.client.put(f"{API}/trains/{train_id}/activities", headers=world.h(by), json={"activities": [
        dict(activity_type=activity, enabled=enabled, remarks_required=remarks_required)]})
    assert r.status_code == 200, r.text
    if stations is not None:
        r = world.client.put(f"{API}/trains/{train_id}/activities/{activity}/stations", headers=world.h(by),
                             json={"station_codes": stations})
        assert r.status_code == 200, r.text
    return r.json()


@pytest.fixture
def sa(world, db):
    """The world's train 12001 runs ADI -> BCT and returns as 12002 BCT -> ADI. Garbage is collected at ADI and
    BRC outbound and at BRC on the return; watering at ND outbound. One journey of today ("trip"), jan on it.
    (The world's own journey, created before any configuration, also follows: ADI and BRC outbound.)"""
    _set_route(db, world.train["id"], OUT_ROUTE)
    world.back = world.create_train(train_no="12002", name="Shatabdi Return")
    _set_route(db, world.back["id"], BACK_ROUTE)
    _put(world, world.train["id"], "garbage", ["BRC", "ADI"])
    _put(world, world.back["id"], "garbage", ["BRC"])
    _put(world, world.train["id"], "watering", ["ND"])
    world.trip = world.create_journey(staff=["jan"], linked_train_id=world.back["id"])
    return world


def _tasks(world, journey_id, activity="garbage", by="jan"):
    r = world.client.get(f"{API}/journeys/{journey_id}/activities/{activity}", headers=world.h(by))
    assert r.status_code == 200, r.text
    return r.json()


def _task(world, code, direction=1, activity="garbage", journey=None):
    tasks = _tasks(world, (journey or world.trip)["id"], activity, by="sup")["tasks"]
    return next(t for t in tasks if t["station_code"] == code and t["direction"] == direction)


def _photo(world, by="jan", kind="garbage_photo"):
    return upload(world.client, world.users[by], world.a.id, kind, data=JPEG + uuid.uuid4().bytes, content_type="image/jpeg")


def _payload(world, task, *, by="jan", activity="garbage", photos=None, **kw):
    body = dict(id=str(uuid.uuid4()), journey_id=task["journey_id"], task_id=task["id"], activity_type=activity,
                remarks="Bins emptied", device_timestamp=now_iso(), **NEAR_BRC, gps_accuracy_m=8.0, location_status="ok",
                photo_media_ids=photos if photos is not None else [_photo(world, by, f"{activity}_photo")])
    body.update(kw)
    return body


def _no_fix(world, task, status="denied", **kw):
    return _payload(world, task, latitude=None, longitude=None, gps_accuracy_m=None, location_status=status, **kw)


def _sync(world, payload, by="jan", op_id=None):
    op = dict(op_id=op_id or str(uuid.uuid4()), type="station_activity.create", payload=payload)
    r = world.client.post(f"{API}/sync/batch", headers=world.h(by), json={"device_id": "dev-factory-0000", "operations": [op]})
    assert r.status_code == 200, r.text
    return r.json()["results"][0]


def _code(result):
    return (result.get("error") or {}).get("code")


def _office(db, world, modules):
    client = db.get(Client, world.a.client_id)
    client.enabled_modules = modules
    db.commit()


# ---- 2.1 Train Master ------------------------------------------------------------------------------------


def test_config_defaults_off_and_lists_only_what_the_office_has(world, db):
    url = f"{API}/trains/{world.train['id']}/activities"
    r = world.client.get(url, headers=world.h("admin"))
    assert r.status_code == 200
    assert [(c["activity_type"], c["enabled"], c["stations"]) for c in r.json()] == [("garbage", False, []), ("watering", False, [])]
    _office(db, world, ["attendance", "watering"])
    assert [c["activity_type"] for c in world.client.get(url, headers=world.h("admin")).json()] == ["watering"]
    _office(db, world, ["attendance"])
    r = world.client.get(url, headers=world.h("admin"))
    assert r.status_code == 403 and r.json()["error"]["code"] == "module_disabled"


def test_config_needs_the_activitys_config_right_and_module(world, db):
    body = {"activities": [dict(activity_type="garbage", enabled=True)]}
    url = f"{API}/trains/{world.train['id']}/activities"
    for who in ("jan", "sup", "contractor"):
        r = world.client.put(url, headers=world.h(who), json=body)
        assert r.status_code == 403 and r.json()["error"]["code"] == "permission_denied", who
    assert world.client.put(url, headers=world.h("manager_b"), json=body).status_code == 404  # another division's
    _office(db, world, ["attendance", "watering"])
    r = world.client.put(url, headers=world.h("manager"), json=body)
    assert r.status_code == 403 and r.json()["error"]["code"] == "module_disabled"
    # A request naming an allowed and a refused activity writes neither.
    r = world.client.put(url, headers=world.h("manager"), json={"activities": [
        dict(activity_type="watering", enabled=True), dict(activity_type="garbage", enabled=True)]})
    assert r.status_code == 403
    assert _count(db, TrainActivity) == 0
    r = world.client.put(url, headers=world.h("manager"), json={"activities": [dict(activity_type="watering", enabled=True)] * 2})
    assert r.status_code == 422
    r = world.client.put(f"{url}/garbage/stations", headers=world.h("manager"), json={"station_codes": []})
    assert r.status_code == 403 and r.json()["error"]["code"] == "module_disabled"


def test_config_change_is_audited_with_before_and_after(world, db):
    _put(world, world.train["id"], "garbage", None, remarks_required=True)
    _put(world, world.train["id"], "garbage", None, remarks_required=True)  # no change: no second entry
    _put(world, world.train["id"], "garbage", None, enabled=False, remarks_required=True)
    db.rollback()
    entries = db.scalars(select(AuditLog).where(AuditLog.action == "train.activity.garbage.update").order_by(AuditLog.created_at)).all()
    assert [e.changes["enabled"] for e in entries] == [{"from": False, "to": True}, {"from": True, "to": False}]
    assert entries[0].changes["remarks_required"] == {"from": False, "to": True}
    assert entries[0].actor_id == world.admin.id


def test_stations_follow_the_route_and_are_kept_when_dropped(world, db):
    url = f"{API}/trains/{world.train['id']}/activities/garbage/stations"
    r = world.client.put(url, headers=world.h("admin"), json={"station_codes": ["BRC"]})
    assert r.status_code == 422 and r.json()["error"]["code"] == "route_unknown"
    _set_route(db, world.train["id"], OUT_ROUTE)
    r = world.client.put(url, headers=world.h("admin"), json={"station_codes": ["BCT", "brc", "ADI"]})
    assert r.status_code == 200
    out = r.json()
    assert [(s["station_code"], s["seq"]) for s in out["stations"]] == [("ADI", 1), ("BRC", 3), ("BCT", 4)]
    assert [(c["code"], c["selected"]) for c in out["route"]] == [("ADI", True), ("ND", False), ("BRC", True), ("BCT", True)]
    for codes, error in ((["XYZ"], "station_not_on_route"), (["BRC", "BRC"], "duplicate_station")):
        r = world.client.put(url, headers=world.h("admin"), json={"station_codes": codes})
        assert r.status_code == 422 and r.json()["error"]["code"] == error
    brc = db.scalar(select(TrainActivityStation).where(TrainActivityStation.station_code == "BRC")).id
    world.client.put(url, headers=world.h("admin"), json={"station_codes": ["ADI"]})
    assert _fresh(db, TrainActivityStation, brc).is_active is False
    world.client.put(url, headers=world.h("admin"), json={"station_codes": ["ADI", "BRC"]})
    db.rollback()
    rows = db.scalars(select(TrainActivityStation).where(TrainActivityStation.station_code == "BRC")).all()
    assert [(s.id, s.is_active) for s in rows] == [(brc, True)]  # the same row, reactivated
    db.rollback()
    entries = db.scalars(select(AuditLog).where(AuditLog.action == "train.activity.garbage.stations").order_by(AuditLog.created_at)).all()
    assert entries[-1].changes["stations"] == {"from": ["ADI"], "to": ["ADI", "BRC"]}
    r = world.client.get(url, headers=world.h("jan"))  # the read right: the crew may look
    assert r.status_code == 200 and [s["station_code"] for s in r.json()["stations"]] == ["ADI", "BRC"]


# ---- 2.2 journey tasks -----------------------------------------------------------------------------------


def test_tasks_come_from_both_trains_in_route_order(sa):
    garbage = _tasks(sa, sa.trip["id"])
    assert [(t["direction"], t["train_no"], t["station_code"], t["seq"]) for t in garbage["tasks"]] == [
        (1, "12001", "ADI", 1), (1, "12001", "BRC", 2), (2, "12002", "BRC", 3)]
    brc_out, brc_back = garbage["tasks"][1], garbage["tasks"][2]
    assert (brc_out["station_name"], brc_out["planned_arrival"], brc_out["planned_departure"]) == ("Vadodara Jn", "07:30:00", "07:35:00")
    assert brc_out["planned_date"] == str(today_ist())
    assert (brc_back["planned_date"], brc_back["planned_arrival"]) == (str(today_ist() + timedelta(days=1)), "19:00:00")
    assert (garbage["done"], garbage["total"]) == (0, 3) and all(t["status"] == "pending" for t in garbage["tasks"])
    assert [(t["direction"], t["station_code"]) for t in _tasks(sa, sa.trip["id"], "watering")["tasks"]] == [(1, "ND")]


def test_auto_planned_journeys_get_tasks_too(sa, db):
    train = db.get(Train, uuid.UUID(sa.train["id"]))
    day = today_ist() + timedelta(days=3)
    j = Journey(division_id=train.division_id, train_id=train.id, journey_date=day, linked_journey_date=day + timedelta(days=1),
                end_date=day + timedelta(days=1), duration_days=1, operational_days=2, daywise=False, inspection_rounds_per_day=1,
                before_inspection_enabled=False, after_inspection_enabled=True, status=JourneyStatus.PLANNED, auto_created=True)
    db.add(j)
    db.flush()
    feedback_plan.refresh(db, j)  # what services/railway.plan_journeys runs for every journey it creates
    db.commit()
    codes = db.scalars(select(JourneyStationTask.station_code).where(
        JourneyStationTask.journey_id == j.id, JourneyStationTask.activity_type == ActivityType.GARBAGE)
        .order_by(JourneyStationTask.seq)).all()
    assert codes == ["ADI", "BRC"]


def test_tasks_follow_train_master_until_the_first_record_then_freeze(sa, db):
    _put(sa, sa.train["id"], "garbage", ["ND", "BRC"])  # ADI dropped, ND added; nothing recorded yet
    assert [(t["direction"], t["station_code"]) for t in _tasks(sa, sa.trip["id"])["tasks"]] == [(1, "ND"), (1, "BRC"), (2, "BRC")]
    db.rollback()
    adi = db.scalar(select(JourneyStationTask).where(JourneyStationTask.journey_id == uuid.UUID(sa.trip["id"]),
                                                     JourneyStationTask.station_code == "ADI",
                                                     JourneyStationTask.activity_type == ActivityType.GARBAGE))
    assert adi is not None and adi.is_active is False  # deactivated, not deleted

    assert _sync(sa, _payload(sa, _task(sa, "BRC")))["outcome"] == "acknowledged"
    frozen = [(t["station_code"], t["seq"], t["is_active"]) for t in _tasks(sa, sa.trip["id"])["tasks"]]
    _put(sa, sa.train["id"], "garbage", ["BCT"])
    _put(sa, sa.train["id"], "garbage", None, enabled=False)
    assert [(t["station_code"], t["seq"], t["is_active"]) for t in _tasks(sa, sa.trip["id"])["tasks"]] == frozen
    # Watering has no record on this journey yet: it still follows.
    _put(sa, sa.train["id"], "watering", ["ADI", "BCT"])
    assert [t["station_code"] for t in _tasks(sa, sa.trip["id"], "watering")["tasks"]] == ["ADI", "BCT"]
    # A new journey takes Train Master as it is now: outbound garbage is off, the return train still has BRC.
    later = sa.create_journey(staff=["jan"], linked_train_id=sa.back["id"], journey_date=today_ist() + timedelta(days=2))
    assert [(t["direction"], t["station_code"]) for t in _tasks(sa, later["id"])["tasks"]] == [(2, "BRC")]


def test_each_task_knows_the_halt_before_it_for_the_alert(sa):
    adi, brc_out, brc_back = _tasks(sa, sa.trip["id"])["tasks"]
    # ADI is the outbound leg's first halt: there is no station before it to alert at.
    assert adi["prev_station_code"] is None and adi["prev_latitude"] is None and adi["prev_is_task"] is False
    assert (brc_out["prev_station_code"], brc_out["prev_station_name"], brc_out["prev_planned_date"],
            brc_out["prev_planned_arrival"], brc_out["prev_planned_departure"]) == (
        "ND", "Nadiad Jn", str(today_ist()), "06:40:00", "06:42:00")
    assert (brc_out["prev_latitude"], brc_out["prev_longitude"]) == pytest.approx((22.694106, 72.855718))
    assert brc_out["prev_is_task"] is False  # Nadiad is a watering station, not a garbage one
    # The return leg starts at Mumbai Central: it only departs, the next day.
    assert (brc_back["prev_station_code"], brc_back["prev_planned_date"], brc_back["prev_planned_arrival"],
            brc_back["prev_planned_departure"]) == ("BCT", str(today_ist() + timedelta(days=1)), None, "15:00:00")


def test_a_previous_halt_that_is_itself_a_station_is_marked(sa):
    _put(sa, sa.train["id"], "watering", ["ND", "BRC"])
    nd, brc = _tasks(sa, sa.trip["id"], "watering")["tasks"]
    assert (nd["prev_station_code"], nd["prev_is_task"]) == ("ADI", False)
    assert (brc["prev_station_code"], brc["prev_is_task"]) == ("ND", True)  # the alert waits until the train leaves ND


def test_the_pull_carries_the_alert_point(sa):
    r = sa.client.get(f"{API}/sync/changes", headers=sa.h("jan"))
    assert r.status_code == 200, r.text
    brc = next(t for t in r.json()["journey_station_tasks"]
               if t["journey_id"] == sa.trip["id"] and t["station_code"] == "BRC" and t["direction"] == 1 and t["activity_type"] == "garbage")
    assert (brc["prev_station_code"], brc["prev_planned_arrival"], brc["prev_is_task"]) == ("ND", "06:40", False)
    assert brc["prev_latitude"] == pytest.approx(22.694106)


def test_a_frozen_task_still_gets_its_alert_point(sa, db):
    """Tasks created before 0033 have no previous halt; one with records keeps its stations but is filled in."""
    assert _sync(sa, _payload(sa, _task(sa, "BRC")))["outcome"] == "acknowledged"
    db.rollback()
    tasks = list(db.scalars(select(JourneyStationTask).where(JourneyStationTask.journey_id == uuid.UUID(sa.trip["id"]))))
    for t in tasks:
        t.prev_station_code = t.prev_latitude = None
    db.commit()
    j = db.get(Journey, uuid.UUID(sa.trip["id"]))
    assert svc.refresh(db, j) is True
    db.commit()
    assert _task(sa, "BRC")["prev_station_code"] == "ND" and _task(sa, "BRC")["prev_latitude"] == pytest.approx(22.694106)
    assert svc.refresh(db, j) is False  # and then idempotent


def test_refresh_is_idempotent(sa, db):
    j = db.get(Journey, uuid.UUID(sa.trip["id"]))
    count = _count(db, JourneyStationTask)
    assert svc.refresh(db, j) is False
    svc.refresh_for_trains(db, [j.train_id, j.linked_train_id])
    db.commit()
    assert _count(db, JourneyStationTask) == count


# ---- 2.3 capture -----------------------------------------------------------------------------------------


def test_capture_is_stored_with_server_owned_fields(sa, db):
    task = _task(sa, "BRC")
    body = _payload(sa, task, photos=[_photo(sa), _photo(sa)])
    before = datetime.now(timezone.utc)
    result = _sync(sa, body)
    assert (result["outcome"], result["http_status"]) == ("acknowledged", 201)
    record = _fresh(db, StationActivityRecord, body["id"])
    assert (record.created_by_id, record.division_id, record.station_code) == (sa.jan.id, sa.a.id, "BRC")
    assert record.server_timestamp >= before - timedelta(seconds=5) and record.device_id == "dev-factory-0000"
    assert [str(m) for m in record.photo_media_ids] == body["photo_media_ids"]
    assert record.risk_flags is None and record.station_distance_m < 200
    for spoof in (dict(created_by_id=str(sa.sup.id)), dict(division_id=str(sa.b.id)), dict(server_timestamp=now_iso()),
                  dict(risk_flags=[]), dict(status="done"), dict(station_code="BCT")):
        r = _sync(sa, {**_payload(sa, task), **spoof})
        assert (r["outcome"], _code(r)) == ("rejected", "validation_error"), spoof
    status = _tasks(sa, sa.trip["id"])
    assert status["done"] == 1 and next(t for t in status["tasks"] if t["id"] == task["id"])["status"] == "done"
    db.rollback()
    assert db.scalar(select(AuditLog).where(AuditLog.action == "station_activity.create")).entity_id == body["id"]


def test_the_place_name_is_stored_and_read_back(sa, db):
    body = _payload(sa, _task(sa, "BRC"), location_name="Platform 2, Vadodara Jn")
    assert _sync(sa, body)["outcome"] == "acknowledged"
    assert _fresh(db, StationActivityRecord, body["id"]).location_name == "Platform 2, Vadodara Jn"
    rec = next(t for t in _tasks(sa, sa.trip["id"])["tasks"] if t["station_code"] == "BRC" and t["direction"] == 1)["records"][0]
    assert rec["location_name"] == "Platform 2, Vadodara Jn"
    assert _sync(sa, _payload(sa, _task(sa, "BRC"), location_name="x" * 301))["outcome"] == "rejected"


def test_replay_is_stored_once_and_a_reused_id_conflicts(sa, db):
    body = _payload(sa, _task(sa, "BRC"))
    op = str(uuid.uuid4())
    assert _sync(sa, body, op_id=op)["outcome"] == "acknowledged"
    again = _sync(sa, body, op_id=op)  # the same operation resent after a lost acknowledgement
    assert again["outcome"] == "acknowledged" and again["replayed"] is True
    requeued = _sync(sa, body)  # the app was killed mid-sync and queued the record again under a new op id
    assert (requeued["outcome"], requeued["replayed"], requeued["http_status"]) == ("acknowledged", True, 200)
    assert _count(db, StationActivityRecord) == 1
    changed = _sync(sa, {**body, "remarks": "Something else"})
    assert (changed["outcome"], _code(changed)) == ("conflict", "idempotency_mismatch")
    assert _count(db, StationActivityRecord) == 1


def test_capture_rejections(sa, db):
    brc = _task(sa, "BRC")

    def rejected(payload, code, by="jan", outcome="rejected"):
        r = _sync(sa, payload, by=by)
        assert (r["outcome"], _code(r)) == (outcome, code), r

    any_photo = [str(uuid.uuid4())]
    # who
    rejected(_payload(sa, brc, photos=any_photo), "permission_denied", by="contractor")
    rejected(_payload(sa, brc, photos=any_photo), "permission_denied", by="manager")
    rejected(_payload(sa, brc, photos=[_photo(sa, "jan2")]), "not_journey_staff", by="jan2")
    rejected(_payload(sa, brc, photos=any_photo), "not_found", by="jan_b")  # another division's journey
    rejected(_payload(sa, brc, photos=any_photo, journey_id=str(uuid.uuid4())), "not_found")
    # when
    rejected(_payload(sa, brc, device_timestamp=(datetime.now(timezone.utc) - timedelta(days=1, hours=1)).isoformat()),
             "outside_journey")
    rejected(_payload(sa, brc, device_timestamp=(datetime.now(timezone.utc) + timedelta(hours=1)).isoformat()), "clock_skew")
    # which station
    rejected(_payload(sa, brc, task_id=str(uuid.uuid4())), "task_not_found")
    rejected(_payload(sa, _task(sa, "ND", activity="watering")), "task_activity_mismatch")  # watering task sent as garbage
    other = sa.create_journey(staff=["jan"], train=sa.back)
    rejected(_payload(sa, brc, journey_id=other["id"]), "task_not_found")  # this journey's task on another journey
    # what was sent
    for bad in (dict(photo_media_ids=[]), dict(photo_media_ids=any_photo * 2), dict(photo_media_ids=[str(uuid.uuid4()) for _ in range(6)]),
                dict(remarks="x" * 501), dict(latitude=None, longitude=None), dict(location_status="denied"),
                dict(device_timestamp="2026-11-30T10:00:00"), dict(activity_type="sweeping")):
        rejected(_payload(sa, brc, photos=any_photo) | bad, "validation_error")
    # photos
    rejected(_payload(sa, brc, photos=[_photo(sa, kind="watering_photo")]), "media_mismatch")
    rejected(_payload(sa, brc, photos=[_photo(sa, "sup")]), "media_not_found")  # someone else's upload
    rejected(_payload(sa, brc, photos=any_photo), "media_not_found")
    pending = str(uuid.uuid4())
    r = sa.client.post(f"{API}/media", headers=auth(sa.jan), json=dict(id=pending, division_id=str(sa.a.id), kind="garbage_photo",
                                                                        content_type="image/jpeg", size_bytes=10, sha256="a" * 64))
    assert r.status_code == 201
    rejected(_payload(sa, brc, photos=[pending]), "media_pending", outcome="retry")  # bytes not uploaded yet
    used = _photo(sa)
    assert _sync(sa, _payload(sa, brc, photos=[used]))["outcome"] == "acknowledged"
    rejected(_payload(sa, brc, photos=[used]), "media_in_use", outcome="conflict")
    # remarks the train requires (checked against the task's own train: the return train here)
    _put(sa, sa.back["id"], "garbage", None, remarks_required=True)
    back_brc = _task(sa, "BRC", direction=2)
    rejected(_payload(sa, back_brc, remarks="   "), "remarks_required")
    rejected(_payload(sa, back_brc, remarks=None), "remarks_required")
    assert _sync(sa, _payload(sa, back_brc, remarks="Collected 3 bags"))["outcome"] == "acknowledged"
    assert _sync(sa, _payload(sa, brc, remarks=None))["outcome"] == "acknowledged"  # the outbound train does not require them
    # the office stops subscribing
    _office(db, sa, ["attendance", "watering"])
    rejected(_payload(sa, brc, photos=any_photo), "module_disabled")


def test_a_cancelled_or_not_yet_started_journey_takes_no_record(sa):
    ahead = sa.create_journey(staff=["jan"], linked_train_id=sa.back["id"], journey_date=today_ist() + timedelta(days=2))
    r = _sync(sa, _payload(sa, _task(sa, "BRC", journey=ahead)))
    assert (r["outcome"], _code(r)) == ("rejected", "outside_journey")
    version = sa.client.get(f"{API}/journeys/{sa.trip['id']}", headers=sa.h("manager")).json()["version"]
    assert sa.client.post(f"{API}/journeys/{sa.trip['id']}/cancel", headers=sa.h("manager"),
                          json=dict(reason="Train cancelled", version=version)).status_code == 200
    r = _sync(sa, _payload(sa, _task(sa, "BRC")))
    assert (r["outcome"], _code(r)) == ("rejected", "journey_cancelled")


def test_a_station_train_master_dropped_can_still_be_recorded(sa, db):
    adi = _task(sa, "ADI")  # the device holds this task when it goes offline
    _put(sa, sa.train["id"], "garbage", ["BRC"])
    assert _fresh(db, JourneyStationTask, adi["id"]).is_active is False
    assert _sync(sa, _payload(sa, adi))["outcome"] == "acknowledged"
    shown = [(t["station_code"], t["is_active"], t["status"]) for t in _tasks(sa, sa.trip["id"])["tasks"]]
    assert ("ADI", False, "done") in shown


def _emergency(world, code, direction=1, activity="garbage", **kw):
    """A record at a station the crew adds on the journey: task_id is the new task's device-made id."""
    stub = dict(id=str(uuid.uuid4()), journey_id=world.trip["id"])
    return _payload(world, stub, activity=activity, emergency_station=dict(station_code=code, direction=direction), **kw)


def test_the_station_list_offers_the_journeys_halts_for_an_emergency_station(sa):
    route = _tasks(sa, sa.trip["id"], "watering")["route"]
    assert [h["code"] for h in route["1"]] == ["ADI", "ND", "BRC", "BCT"]
    assert [h["code"] for h in route["2"]] == ["BCT", "BRC", "ND", "ADI"]


def test_an_emergency_station_is_added_with_its_first_record(sa, db):
    body = _emergency(sa, "BRC", activity="watering", photos=[_photo(sa, kind="watering_photo")])
    result = _sync(sa, body)
    assert result["outcome"] == "acknowledged", result
    task = _fresh(db, JourneyStationTask, body["task_id"])
    assert (task.is_emergency, task.is_active, task.station_code, task.direction, task.train_no) == (True, True, "BRC", 1, "12001")
    assert (task.station_name, task.planned_arrival, task.seq) == ("Vadodara Jn", time(7, 30), 2)  # after ND
    assert _fresh(db, StationActivityRecord, body["id"]).task_id == task.id
    watering = _tasks(sa, sa.trip["id"], "watering")
    assert [(t["station_code"], t["is_emergency"], t["status"]) for t in watering["tasks"]] == [
        ("ND", False, "pending"), ("BRC", True, "done")]
    assert _sync(sa, body)["replayed"] is True  # resent: stored once
    # A crew mate's next record at the same station goes to the same task, with or without emergency_station.
    again = _emergency(sa, "BRC", activity="watering", photos=[_photo(sa, kind="watering_photo")], task_id=body["task_id"])
    assert _sync(sa, again)["outcome"] == "acknowledged"
    # Train Master changes no longer touch the list (frozen), so the emergency station stays.
    _put(sa, sa.train["id"], "watering", ["ADI"])
    assert [t["station_code"] for t in _tasks(sa, sa.trip["id"], "watering")["tasks"]] == ["ND", "BRC"]
    pulled = [t for t in sa.client.get(f"{API}/sync/changes", headers=sa.h("jan")).json()["journey_station_tasks"]
              if t["id"] == body["task_id"]]
    assert pulled[0]["is_emergency"] is True
    db.rollback()
    assert db.scalar(select(AuditLog).where(AuditLog.action == "journey.station_task.watering.emergency")).entity_id == body["task_id"]


def test_an_emergency_station_already_listed_uses_that_task(sa, db):
    listed = _task(sa, "BRC")
    body = _emergency(sa, "BRC")  # two crew members added it offline, or Train Master lists it already
    assert _sync(sa, body)["outcome"] == "acknowledged"
    assert _fresh(db, StationActivityRecord, body["id"]).task_id == uuid.UUID(listed["id"])
    assert _fresh(db, JourneyStationTask, body["task_id"]) is None


def test_an_emergency_station_must_be_a_halt_of_that_leg(sa, db):
    for code, direction in (("NDLS", 1), ("XYZ", 2)):
        r = _sync(sa, _emergency(sa, code, direction))
        assert (r["outcome"], _code(r)) == ("rejected", "station_not_on_route"), r
    r = _sync(sa, {**_emergency(sa, "BRC"), "emergency_station": dict(station_code="BRC", direction=3)})
    assert (r["outcome"], _code(r)) == ("rejected", "validation_error")
    r = _sync(sa, _payload(sa, dict(id=str(uuid.uuid4()), journey_id=sa.trip["id"])))  # unknown task, nothing to add
    assert (r["outcome"], _code(r)) == ("rejected", "task_not_found")
    assert _count(db, StationActivityRecord) == 0


def test_denied_or_unavailable_location_is_saved_and_flagged(sa, db):
    denied = _no_fix(sa, _task(sa, "BRC"))
    assert _sync(sa, denied)["outcome"] == "acknowledged"
    record = _fresh(db, StationActivityRecord, denied["id"])
    assert (record.location_status, record.risk_flags, record.station_distance_m) == (LocationStatus.DENIED, ["location_denied"], None)
    unavailable = _no_fix(sa, _task(sa, "ADI"), status="unavailable")
    assert _sync(sa, unavailable)["outcome"] == "acknowledged"
    assert _fresh(db, StationActivityRecord, unavailable["id"]).risk_flags == ["location_unavailable"]


def test_the_geofence_is_off_unless_configured_and_never_refuses(sa, db, monkeypatch):
    body = _payload(sa, _task(sa, "BRC"), **FAR)
    assert _sync(sa, body)["outcome"] == "acknowledged"
    record = _fresh(db, StationActivityRecord, body["id"])
    assert record.risk_flags is None and record.station_distance_m > 700_000
    monkeypatch.setattr(get_settings(), "station_geofence_m", 500)
    far = _payload(sa, _task(sa, "ADI"), **FAR)
    assert _sync(sa, far)["outcome"] == "acknowledged"
    assert _fresh(db, StationActivityRecord, far["id"]).risk_flags == ["far_from_station"]
    rows = sa.client.get(f"{API}/reports/station-activities", headers=sa.h("manager"),
                         params={"activity_type": "garbage", "journey_id": sa.trip["id"]}).json()["items"]
    assert {(r["station_code"], r["direction"]): r["far_from_station"] for r in rows if r["record_count"]} == {("BRC", 1): False, ("ADI", 1): True}
    near = _payload(sa, _task(sa, "BRC", direction=2))
    assert _sync(sa, near)["outcome"] == "acknowledged"
    assert _fresh(db, StationActivityRecord, near["id"]).risk_flags is None


def test_garbage_and_watering_do_not_leak_into_each_other(sa, db):
    water = _task(sa, "ND", activity="watering")
    r = _sync(sa, _payload(sa, water, activity="watering", photos=[_photo(sa)]))
    assert _code(r) == "media_mismatch"  # a garbage photo is no watering evidence
    assert _sync(sa, _payload(sa, water, activity="watering"))["outcome"] == "acknowledged"
    assert _tasks(sa, sa.trip["id"])["done"] == 0
    assert _tasks(sa, sa.trip["id"], "watering")["done"] == 1
    # The watering record froze watering only: garbage still follows Train Master.
    _put(sa, sa.train["id"], "garbage", ["BCT"])
    assert [t["station_code"] for t in _tasks(sa, sa.trip["id"])["tasks"]] == ["BCT", "BRC"]
    _office(db, sa, ["attendance", "garbage"])
    assert _code(_sync(sa, _payload(sa, water, activity="watering", photos=[str(uuid.uuid4())]))) == "module_disabled"
    assert _sync(sa, _payload(sa, _task(sa, "BCT")))["outcome"] == "acknowledged"
    pull = sa.client.get(f"{API}/sync/changes", headers=sa.h("jan")).json()
    for key in ("train_activities", "train_activity_stations", "journey_station_tasks", "station_activity_records"):
        assert {row["activity_type"] for row in pull[key]} == {"garbage"}, key
    r = sa.client.get(f"{API}/reports/station-activities", headers=sa.h("manager"), params={"activity_type": "watering"})
    assert r.status_code == 403 and r.json()["error"]["code"] == "module_disabled"


def test_each_photo_is_read_under_its_own_activitys_permission(sa, db):
    body = _payload(sa, _task(sa, "BRC"))
    assert _sync(sa, body)["outcome"] == "acknowledged"
    url = f"{API}/media/{body['photo_media_ids'][0]}/download"
    assert sa.client.get(url, headers=sa.h("contractor")).status_code == 200
    db.add(RolePermission(role_id=int(RoleId.CONTRACTOR), permission_code="garbage.read", division_id=sa.a.id,
                          effect=PermissionEffect.DENY))
    db.commit()
    assert sa.client.get(url, headers=sa.h("contractor")).status_code == 403


# ---- 2.4 pull --------------------------------------------------------------------------------------------


def test_pull_sends_config_tasks_and_every_crew_members_records(sa):
    sup_body = _payload(sa, _task(sa, "BRC"), by="sup")
    assert _sync(sa, sup_body, by="sup")["outcome"] == "acknowledged"
    pull = sa.client.get(f"{API}/sync/changes", headers=sa.h("jan")).json()
    assert {(c["train_id"], c["activity_type"]) for c in pull["train_activities"]} == {
        (sa.train["id"], "garbage"), (sa.back["id"], "garbage"), (sa.train["id"], "watering")}
    mine = [t for t in pull["journey_station_tasks"] if t["journey_id"] == sa.trip["id"]]
    assert sorted((t["activity_type"], t["direction"], t["station_code"]) for t in mine) == [
        ("garbage", 1, "ADI"), ("garbage", 1, "BRC"), ("garbage", 2, "BRC"), ("watering", 1, "ND")]
    [rec] = pull["station_activity_records"]
    assert (rec["id"], rec["created_by_id"], rec["created_by_name"]) == (sup_body["id"], str(sa.sup.id), "Sup")  # a crew mate's
    assert pull["station_activity_photos"] == [dict(record_id=sup_body["id"], media_id=sup_body["photo_media_ids"][0], position=1)]
    assert not {"bytes", "content", "url", "photo_media_ids"} & rec.keys()
    # Someone not on the journey, and another division, get none of the records.
    assert sa.client.get(f"{API}/sync/changes", headers=sa.h("jan2")).json()["station_activity_records"] == []
    other = sa.client.get(f"{API}/sync/changes", headers=sa.h("jan_b")).json()
    assert other["train_activities"] == other["journey_station_tasks"] == other["station_activity_records"] == []


def test_pull_since_a_cursor_sends_only_what_changed(sa):
    first = sa.client.get(f"{API}/sync/changes", headers=sa.h("jan")).json()
    assert first["full"] is True
    body = _payload(sa, _task(sa, "BRC"))
    assert _sync(sa, body)["outcome"] == "acknowledged"
    delta = sa.client.get(f"{API}/sync/changes", headers=sa.h("jan"), params={"since": first["cursor"]}).json()
    assert delta["full"] is False
    assert [r["id"] for r in delta["station_activity_records"]] == [body["id"]]


def test_a_cursor_from_before_station_activities_still_works(world, db):
    """A device that last synced before this feature existed sends its old cursor: every key it knew comes as
    before, and the new ones carry everything set up since."""
    from sqlalchemy import update

    from app.models import StaffAllocation

    # Make the journey an hour old, so it lies outside the cursor's resend overlap (sync.CURSOR_OVERLAP).
    hour_ago = utcnow() - timedelta(hours=1)
    db.execute(update(Journey).values(updated_at=hour_ago))
    db.execute(update(StaffAllocation).values(updated_at=hour_ago))
    db.commit()
    old = world.client.get(f"{API}/sync/changes", headers=world.h("jan")).json()
    assert old["train_activities"] == [] and old["journey_station_tasks"] == []
    _set_route(db, world.train["id"], OUT_ROUTE)
    _put(world, world.train["id"], "garbage", ["BRC"])
    delta = world.client.get(f"{API}/sync/changes", headers=world.h("jan"), params={"since": old["cursor"]}).json()
    assert {"cursor", "full", "divisions", "policies", "trains", "inventory_items", "question_banks", "complaint_departments",
            "complaint_categories", "journeys", "face_profiles", "fingerprint_profiles", "client"} <= delta.keys()
    assert [(c["activity_type"], c["enabled"]) for c in delta["train_activities"]] == [("garbage", True)]
    # The journey jan already holds was not itself changed, yet its new task arrives.
    assert world.journey["id"] not in [j["id"] for j in delta["journeys"]]
    assert [(t["journey_id"], t["station_code"]) for t in delta["journey_station_tasks"]] == [(world.journey["id"], "BRC")]


# ---- 2.5 report ------------------------------------------------------------------------------------------


def test_station_wise_report(sa):
    assert _sync(sa, _payload(sa, _task(sa, "BRC"), photos=[_photo(sa), _photo(sa)]))["outcome"] == "acknowledged"
    assert _sync(sa, _no_fix(sa, _task(sa, "BRC"), by="sup"), by="sup")["outcome"] == "acknowledged"
    url = f"{API}/reports/station-activities"

    def get(by="manager", **params):
        r = sa.client.get(url, headers=sa.h(by), params={"activity_type": "garbage", **params})
        assert r.status_code == 200, r.text
        return r.json()

    page = get(journey_id=sa.trip["id"])
    assert page["total"] == 3
    rows = {(x["direction"], x["station_code"]): x for x in page["items"]}
    brc = rows[(1, "BRC")]
    assert (brc["status"], brc["record_count"], brc["photo_count"], brc["location_flagged"]) == ("done", 2, 3, True)
    assert brc["captured_by"] == ["Jan", "Sup"] and brc["location_statuses"] == ["ok", "denied"]
    assert brc["first_captured_at"] and brc["last_captured_at"] and brc["last_received_at"]
    assert (rows[(1, "ADI")]["status"], rows[(1, "ADI")]["record_count"]) == ("pending", 0)
    trip = dict(journey_id=sa.trip["id"])
    for params, expected in (({"status": "done", **trip}, 1), ({"status": "pending", **trip}, 2),
                             ({"location_flagged": "true", **trip}, 1), ({"location_flagged": "false", **trip}, 2),
                             ({"station_code": "brc", **trip}, 2), ({"train_id": sa.back["id"]}, 3),
                             ({"date_from": str(today_ist() + timedelta(days=1))}, 0)):
        assert get(**params)["total"] == expected, params
    paged = get(page_size=2, page=2, **trip)
    assert (paged["total"], len(paged["items"])) == (3, 1)
    # Division-scoped: the world's own journey (ADI, BRC) is in the division too; another division sees nothing.
    assert get(by="contractor")["total"] == 5
    assert get(by="manager_b")["total"] == 0
    r = sa.client.get(url, headers=sa.h("manager"), params={"activity_type": "garbage", "date_from": "2026-12-02", "date_to": "2026-12-01"})
    assert r.status_code == 422
