"""A Super Admin's master password signs in as any other employee (migration 0063)."""

from sqlalchemy import select

from app.models import AuditLog, AuthSession, MasterPassword, SecurityEvent, UserStatus
from app.services.auth import set_password
from tests.factories import auth
from tests.test_security import login

API = "/api/v1"
OWN = "Own-Password-1"
MASTER = "Master-Key-77"


def _setup(world):
    for name, pw in (("sa", OWN), ("jan", "Jan-Password-1"), ("admin", "Admin-Password-1")):
        set_password(world.db, world.users[name], pw, source="admin")
    world.db.commit()


def _set(world, current=OWN, new=MASTER, who="sa"):
    return world.client.put(f"{API}/auth/master-password", headers=world.h(who),
                            json={"current_password": current, "new_password": new})


def test_set_with_own_password_then_sign_in_as_anyone_but_a_super_admin(world, db, fakes):
    _setup(world)
    assert world.client.get(f"{API}/auth/master-password", headers=world.h("sa")).json() == {"set": False, "set_at": None}
    # Only a Super Admin, only with their own password, strong enough, not their own password.
    assert _set(world, who="admin", current="Admin-Password-1").status_code == 403
    assert _set(world, current="wrong-one-1").status_code == 401
    assert _set(world, new="onlyletters").json()["error"]["code"] == "weak_password"
    assert _set(world, new=OWN).json()["error"]["code"] == "password_unchanged"
    r = _set(world)
    assert r.status_code == 200 and r.json()["set"] is True, r.text
    db.rollback()
    assert MASTER not in db.get(MasterPassword, world.sa.id).password_hash  # stored hashed

    r = login(world.client, world.jan.emp_id, MASTER)
    assert r.status_code == 200, r.text
    assert r.json()["method"] == "master"
    me = world.client.get(f"{API}/auth/me", headers={"Authorization": f"Bearer {r.json()['access_token']}"}).json()
    assert me["user"]["id"] == str(world.jan.id)
    # The employee's own password still works; a Super Admin cannot be opened with it.
    assert login(world.client, world.jan.emp_id, "Jan-Password-1").json()["method"] == "password"
    assert login(world.client, world.sa.emp_id, MASTER).status_code == 401
    db.rollback()
    assert db.scalar(select(AuditLog).where(AuditLog.action == "auth.master_sign_in", AuditLog.actor_id == world.sa.id))
    assert db.scalar(select(SecurityEvent).where(SecurityEvent.type == "auth.master_sign_in", SecurityEvent.user_id == world.jan.id))
    assert db.scalar(select(AuthSession).where(AuthSession.user_id == world.jan.id, AuthSession.method == "master"))


def test_it_stops_with_the_super_admin_and_can_be_changed_or_removed(world, db, fakes):
    _setup(world)
    assert _set(world).status_code == 200
    assert _set(world, new="Master-Key-88").status_code == 200  # changed: the old one no longer opens anything
    assert login(world.client, world.jan.emp_id, MASTER).status_code == 401
    assert login(world.client, world.jan.emp_id, "Master-Key-88").status_code == 200
    # An inactive Super Admin's master password opens nothing.
    world.sa.status = UserStatus.INACTIVE
    db.commit()
    assert login(world.client, world.jan.emp_id, "Master-Key-88").status_code == 401
    world.sa.status = UserStatus.ACTIVE
    db.commit()
    auth(world.sa)
    r = world.client.post(f"{API}/auth/master-password/remove", headers=world.h("sa"), json={"current_password": OWN})
    assert r.status_code == 200 and r.json()["set"] is False
    assert login(world.client, world.jan.emp_id, "Master-Key-88").status_code == 401
