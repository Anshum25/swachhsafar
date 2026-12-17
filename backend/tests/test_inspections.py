import uuid

from tests.factories import now_iso, upload

API = "/api/v1/inspections"


def inspect(world, coach="B1", day=1, rnd=1, phase="B", by="sup", journey=None, photo=True, **extra):
    user = world.users[by]
    body = dict(id=str(uuid.uuid4()), journey_id=(journey or world.journey)["id"], coach_code=coach, day=day, round=rnd,
                phase=phase, device_timestamp=now_iso(), latitude=23.1, longitude=79.9, comments="ok", **extra)
    if photo:
        body["photo_media_id"] = upload(world.client, user, world.a.id, "inspection_photo")
    return world.client.post(API, headers=world.h(by), json=body)


def test_any_round_and_phase_in_any_order(world):
    """Every slot of an open day can be taken in any order: After before Before, round 2 before round 1."""
    assert inspect(world, rnd=2, phase="A").status_code == 201
    assert inspect(world, rnd=1, phase="A").status_code == 201
    assert inspect(world, rnd=2, phase="B").status_code == 201
    assert inspect(world, rnd=1, phase="B").status_code == 201
    r = inspect(world, rnd=3, phase="B")
    assert r.status_code == 422 and r.json()["error"]["code"] == "round_out_of_range"


def test_grid_opens_every_slot_of_the_open_day(world):
    grid = world.client.get(f"{API}/journeys/{world.journey['id']}/status", headers=world.h("sup")).json()
    day1 = [c for c in grid if c["coach_code"] == "B1" and c["day"] == 1][0]
    assert day1["day_open"] and {c["status"] for c in day1["cells"]} == {"open"}


def test_duplicate_and_unknown_coach(world):
    assert inspect(world).status_code == 201
    r = inspect(world)
    assert r.status_code == 409 and r.json()["error"]["code"] == "duplicate_inspection"
    r = inspect(world, coach="Z9")
    assert r.status_code == 422 and r.json()["error"]["code"] == "unknown_coach"


def test_not_daywise_has_one_day(world):
    # Not day-wise: the rounds are the journey's whole count, all taken against day 1.
    r = inspect(world, day=2)
    assert r.status_code == 422 and r.json()["error"]["code"] == "day_out_of_range"


def test_phase_disabled_by_train_config(world):
    after_only = world.create_train(train_no="13001", before_inspection_enabled=False, inspection_rounds_per_day=1)
    j = world.create_journey(train=after_only)
    r = inspect(world, journey=j, phase="B")
    assert r.status_code == 422 and r.json()["error"]["code"] == "phase_disabled"
    assert inspect(world, journey=j, phase="A").status_code == 201


def test_video_attachment_and_photo_policy(world):
    video = upload(world.client, world.sup, world.a.id, "inspection_video",
                   data=b"\x00\x00\x00\x18ftypmp42" + bytes(300), content_type="video/mp4")
    r = inspect(world, video_media_id=video)
    assert r.status_code == 201 and r.json()["video_media_id"] == video
    r = inspect(world, coach="S1", photo=False)
    assert r.status_code == 422 and r.json()["error"]["code"] == "media_required"


def test_janitor_not_on_journey_cannot_inspect(world):
    r = inspect(world, by="jan2", photo=False)
    assert r.status_code == 404  # journey invisible to unallocated janitor
    r = inspect(world, by="jan", photo=False)
    assert r.status_code == 403  # janitors lack inspections.submit


def test_grid_and_completion(world):
    inspect(world)
    inspect(world, phase="A")
    grid = world.client.get(f"{API}/journeys/{world.journey['id']}/status", headers=world.h("sup")).json()
    b1d1 = next(g for g in grid if g["coach_code"] == "B1" and g["day"] == 1)
    assert (b1d1["required"], b1d1["done"], b1d1["day_open"]) == (4, 2, True)
    statuses = {(c["round"], c["phase"]): c["status"] for c in b1d1["cells"]}
    assert statuses == {(1, "B"): "taken", (1, "A"): "taken", (2, "B"): "open", (2, "A"): "open"}
    assert not any(g["day"] == 2 for g in grid)
    summary = world.client.get(f"/api/v1/journeys/{world.journey['id']}/summary", headers=world.h("manager")).json()
    assert summary["inspections_required"] == 2 * 2 * 2 and summary["inspections_done"] == 2  # coaches x rounds x phases
    assert summary["inspection_completion_pct"] == 25.0


def test_daywise_only_current_day(world):
    daywise = world.create_train(train_no="14001", daywise=True, inspection_rounds_per_day=1, before_inspection_enabled=False)
    j = world.create_journey(train=daywise)
    assert inspect(world, journey=j, phase="A").status_code == 201
    grid = world.client.get(f"{API}/journeys/{j['id']}/status", headers=world.h("sup")).json()
    assert [g["day_open"] for g in grid if g["coach_code"] == "B1"] == [True, False]


def test_up_to_100_inspections_per_round(world):
    train = world.create_train(train_no="15025", inspection_columns=2, inspection_rounds_per_day=100)
    j = world.create_journey(train=train)
    assert inspect(world, journey=j, rnd=100).status_code == 201
    assert inspect(world, journey=j, rnd=101).status_code == 422
    r = world.client.patch(f"/api/v1/trains/{train['id']}", headers=world.h("manager"), json={"inspection_rounds_per_day": 101})
    assert r.status_code == 422


def test_rounds_as_columns(world):
    """Train Master's rounds become columns (going + return, so 2 rounds give 4) and its inspections the rows;
    every round column is open while the journey runs, and an inspection's `day` is its round."""
    train = world.create_train(train_no="15001", inspection_columns=4, inspection_rounds_per_day=3,
                               before_inspection_enabled=True)
    j = world.create_journey(train=train)
    assert j["inspection_columns"] == 4
    assert inspect(world, journey=j, day=4, rnd=3, phase="A").status_code == 201
    r = inspect(world, journey=j, day=5)
    assert r.status_code == 422 and r.json()["error"]["code"] == "day_out_of_range" and "Round" in r.json()["error"]["message"]
    grid = world.client.get(f"{API}/journeys/{j['id']}/status", headers=world.h("sup")).json()
    b1 = [g for g in grid if g["coach_code"] == "B1"]
    assert [g["day"] for g in b1] == [1, 2, 3, 4] and all(g["day_open"] for g in b1)
    assert {(c["round"], c["phase"]) for c in b1[0]["cells"]} == {(r, ph) for r in (1, 2, 3) for ph in ("B", "A")}
    summary = world.client.get(f"/api/v1/journeys/{j['id']}/summary", headers=world.h("manager")).json()
    assert summary["inspections_required"] == 2 * 4 * 3 * 2  # coaches x columns x rows x phases


def test_daywise_rounds_lock_other_days(world):
    """Day-wise: the rounds are taken on each operational day (days x rounds columns) and only today's are open."""
    train = world.create_train(train_no="15002", daywise=True, inspection_columns=2, inspection_rounds_per_day=1,
                               operational_days=3, before_inspection_enabled=False)
    j = world.create_journey(train=train)
    grid = world.client.get(f"{API}/journeys/{j['id']}/status", headers=world.h("sup")).json()
    assert [g["day_open"] for g in grid if g["coach_code"] == "B1"] == [True, True, False, False, False, False]
    assert inspect(world, journey=j, day=2, phase="A").status_code == 201  # day 1, round 2
    r = inspect(world, journey=j, day=3, phase="A")  # day 2, round 1: not today
    assert r.status_code == 422 and r.json()["error"]["code"] == "day_not_open"
    # Days x rounds must fit the 30 columns an inspection can name.
    r = world.client.patch(f"/api/v1/trains/{train['id']}", headers=world.h("manager"),
                           json={"operational_days": 4, "inspection_columns": 10})
    assert r.status_code == 422 and r.json()["error"]["code"] == "too_many_inspection_columns"


def test_delete_needs_its_right_and_reopens_the_slot(world):
    """inspections.delete (Role rights; Super Admin and Admin by default): the record goes, its slot opens again."""
    rec = inspect(world).json()
    url = f"{API}/{rec['id']}"
    assert world.client.delete(url, headers=world.h("manager")).status_code == 403
    assert world.client.delete(url, headers=world.h("sup")).status_code == 403
    r = world.client.delete(url, headers=world.h("admin"))
    assert r.status_code == 200 and r.json() == {"id": rec["id"], "deleted": True}
    assert world.client.get(url, headers=world.h("admin")).status_code == 404
    grid = world.client.get(f"{API}/journeys/{world.journey['id']}/status", headers=world.h("sup")).json()
    cell = [c for c in grid if c["coach_code"] == "B1" and c["day"] == 1][0]["cells"]
    assert {x["status"] for x in cell if x["round"] == 1 and x["phase"] == "B"} == {"open"}
    assert inspect(world).status_code == 201  # retaken
    assert world.client.delete(url, headers=world.h("admin")).status_code == 404


def test_fill_places_names_the_place_and_restamps_the_photo(world):
    """The timer job: an inspection synced without an address gets one, and its photo a new band."""
    import hashlib
    import io

    from PIL import Image

    from app.models import Inspection, MediaObject
    from app.providers.storage import get_storage
    from app.services.places import fill_places

    buf = io.BytesIO()
    Image.new("RGB", (640, 480), (200, 200, 200)).save(buf, "JPEG")
    photo = upload(world.client, world.sup, world.a.id, "inspection_photo", data=buf.getvalue(), content_type="image/jpeg")
    rec = inspect(world, photo=False, photo_media_id=photo).json()
    named = inspect(world, phase="A", location_name="Already named").json()

    class Geo:
        enabled = True
        calls = 0

        def reverse(self, lat, lon):
            Geo.calls += 1
            return "Platform 1, Jabalpur Junction, Madhya Pradesh"

    before = world.db.get(MediaObject, uuid.UUID(photo)).sha256
    out = fill_places(world.db, Geo(), get_storage())
    assert (out["filled"], out["restamped"], out["remaining"]) == (1, 1, 0) and Geo.calls == 1
    world.db.expire_all()
    assert world.db.get(Inspection, uuid.UUID(rec["id"])).location_name.startswith("Platform 1")
    assert world.db.get(Inspection, uuid.UUID(named["id"])).location_name == "Already named"
    media = world.db.get(MediaObject, uuid.UUID(photo))
    with get_storage().open(media.storage_path) as fh:
        data = fh.read()
    assert media.sha256 != before and media.sha256 == hashlib.sha256(data).hexdigest() and media.size_bytes == len(data)
    img = Image.open(io.BytesIO(data))
    assert img.size == (640, 480) and img.getpixel((2, 478))[0] < 40  # the dark band at the foot
    assert fill_places(world.db, Geo(), get_storage())["checked"] == 0  # nothing left to do
