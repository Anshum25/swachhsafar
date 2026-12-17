"""An employee's photo: set by an administrator, shown on the profile and under the name in the attendance summary."""

from app.timeutil import today_ist
from tests.factories import upload

API = "/api/v1"


def test_user_photo(world):
    c, H = world.client, world.h
    jan = world.users["jan"]
    photo = upload(c, world.admin, world.a.id, "profile_photo")

    # Only someone who manages the employee sets it.
    assert c.put(f"{API}/users/{jan.id}/photo", headers=H("jan2"), json={"media_id": photo}).status_code == 403
    r = c.put(f"{API}/users/{jan.id}/photo", headers=H("admin"), json={"media_id": photo})
    assert r.status_code == 200, r.text
    assert r.json()["photo_media_id"] == photo
    assert c.get(f"{API}/users/{jan.id}", headers=H("manager")).json()["photo_media_id"] == photo

    # Not a photo of another kind, nor one somebody else uploaded.
    other_kind = upload(c, world.admin, world.a.id, "attendance_photo")
    assert c.put(f"{API}/users/{jan.id}/photo", headers=H("admin"), json={"media_id": other_kind}).status_code == 422
    by_manager = upload(c, world.manager, world.a.id, "profile_photo")
    assert c.put(f"{API}/users/{jan.id}/photo", headers=H("admin"), json={"media_id": by_manager}).status_code == 422

    # Printed beside the name in the attendance summary.
    today = today_ist().isoformat()
    att = c.get(f"{API}/reports/attendance-summary", headers=H("manager"),
                params=dict(date_from=today, date_to=today, journey_id=world.journey["id"]))
    assert att.status_code == 200, att.text
    staff = {s["user_id"]: s for j in att.json()["journeys"] for s in j["staff"]}
    assert staff[str(jan.id)]["photo_media_id"] == photo
    assert staff[str(world.sup.id)]["photo_media_id"] is None

    # Readable by the employee, whoever reads that report (a Contractor, without users.read) and user managers;
    # not by staff of another station.
    for who in ("jan", "contractor", "manager"):
        assert c.get(f"{API}/media/{photo}/download", headers=H(who)).status_code == 200, who
    assert c.get(f"{API}/media/{photo}/download", headers=H("jan_b")).status_code == 403
    assert c.get(f"{API}/media/{photo}", headers=H("jan_b")).status_code == 404

    r = c.delete(f"{API}/users/{jan.id}/photo", headers=H("admin"))
    assert r.status_code == 200 and r.json()["photo_media_id"] is None
