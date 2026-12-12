"""The ACCA and ACCA-CUM-Supervisor roles (migration 0054): as Janitor and Supervisor/EHK everywhere."""

from datetime import timedelta

import pytest
import sqlalchemy as sa

from app.models import RoleId
from app.security.catalog import ROLES
from app.timeutil import today_ist
from tests.factories import auth, make_user

API = "/api/v1"
ACCA, ACCA_SUP = int(RoleId.ACCA), int(RoleId.ACCA_SUPERVISOR)


def _create(world, who, role_id, emp_id="AAA-N1"):
    return world.client.post(f"{API}/users", headers=world.h(who), json=dict(
        emp_id=emp_id, name="New Person", role_id=role_id, division_id=str(world.a.id)))


@pytest.mark.parametrize("who, status", [("sa", 201), ("admin", 201), ("manager", 201), ("sup", 403), ("jan", 403)])
def test_those_who_create_janitors_create_acca(world, who, status):
    for role in (ACCA, ACCA_SUP):
        assert _create(world, who, role, f"AAA-N{role}").status_code == status


def test_the_roles_are_listed_and_manage_nobody(world, db):
    listed = {r["id"]: (r["code"], r["name"], r["level"]) for r in world.client.get(f"{API}/roles", headers=world.h("admin")).json()}
    assert listed == {int(i): (code, name, level) for i, code, name, level in ROLES}
    assert (listed[ACCA][1], listed[ACCA_SUP][1]) == ("ACCA", "ACCA-CUM-Supervisor")
    both = make_user(db, world.a, RoleId.ACCA_SUPERVISOR, "both")
    assert world.client.post(f"{API}/users", headers=auth(both), json=dict(
        emp_id="AAA-N2", name="New Person", role_id=5, division_id=str(world.a.id))).status_code == 403


@pytest.mark.parametrize("role, like", [(RoleId.ACCA, "jan"), (RoleId.ACCA_SUPERVISOR, "sup")])
def test_they_start_with_the_rights_of_the_role_they_work_as(world, db, role, like):
    rights = lambda h: world.client.get(f"{API}/auth/me", headers=h).json()["divisions"][str(world.a.id)]  # noqa: E731
    assert sorted(rights(auth(make_user(db, world.a, role, "new")))) == sorted(rights(world.h(like)))


def test_on_a_journey_and_its_reports(world, db):
    both, acca = make_user(db, world.a, RoleId.ACCA_SUPERVISOR, "both"), make_user(db, world.a, RoleId.ACCA, "acca")
    day = today_ist() + timedelta(days=3)
    refused = world.client.post(f"{API}/journeys", headers=world.h("manager"), json=dict(
        division_id=str(world.a.id), train_id=world.train["id"], journey_date=str(day), supervisor_id=str(acca.id), staff_ids=[]))
    assert refused.status_code == 422  # an ACCA is not a supervisor
    j = world.create_journey(staff=["jan"], journey_date=day, supervisor_id=str(both.id), staff_ids=[str(world.jan.id), str(acca.id)])
    assert j["supervisor_id"] == str(both.id)
    staff = world.client.get(f"{API}/journeys/{j['id']}", headers=world.h("manager")).json()["staff"]
    assert staff[0]["role_id"] == ACCA_SUP and {s["role_id"] for s in staff[1:]} == {5, ACCA}
    q = dict(division_id=str(world.a.id), date_from=str(day), date_to=str(day), journey_id=j["id"])
    att = world.client.get(f"{API}/reports/attendance-summary", headers=world.h("manager"), params=q).json()["journeys"][0]
    assert [(s["slot"], s["user_id"] == str(both.id)) for s in att["staff"]] == [("EHK", True), ("G1", False), ("G2", False)]
    # The report names each person's role: the ACCA-cum-Supervisor as such, then the Janitor and the ACCA.
    assert att["staff"][0]["role"] == "ACCA-CUM-Supervisor" and sorted(s["role"] for s in att["staff"][1:]) == ["ACCA", "Janitor"]
    psi = world.client.get(f"{API}/reports/psi-statement", headers=world.h("manager"), params=q).json()["journeys"][0]
    assert psi["target_janitors"] == 2
    # A running journey may be handed to one.
    r = world.client.get(f"{API}/journeys/{world.journey['id']}", headers=world.h("manager")).json()
    r = world.client.post(f"{API}/journeys/{r['id']}/supervisor", headers=world.h("manager"), json=dict(supervisor_id=str(both.id), version=r["version"]))
    assert r.status_code == 200, r.text


@pytest.mark.parametrize("text, role", [("ACCA", ACCA), ("8", None), ("ACCA-CUM-Supervisor", ACCA_SUP), ("acca cum  supervisor", ACCA_SUP),
                                        ("ACCA - Cum - Supervisor", ACCA_SUP), ("9", None), ("Supervisor / EHK", 4)])
def test_import_reads_the_role_names(text, role):
    from app.services.user_import import _role

    assert _role(text) == role


def test_0054_copies_the_rights_set_by_then(request, tmp_path):
    from tests.conftest import SQLITE, run_migrations

    if SQLITE:
        url = f"sqlite:///{(tmp_path / 'pre0054.db').as_posix()}"
    else:
        server, url_for = request.getfixturevalue("pg")
        server.psql("DROP DATABASE IF EXISTS swachh_pre0054 WITH (FORCE);")
        server.psql("CREATE DATABASE swachh_pre0054;")
        url = url_for("swachh_pre0054")
    run_migrations(url, "0053")
    engine = sa.create_engine(url)
    from sqlalchemy.orm import Session

    from app.models import RolePermission
    from tests.factories import make_division_row

    with Session(engine) as db:
        d = make_division_row(db, "ZZZ")
        db.add(RolePermission(role_id=5, permission_code="garbage.submit", client_id=d.client_id, effect="deny"))
        db.add(RolePermission(role_id=4, permission_code="reports.read", division_id=d.id, effect="allow"))
        db.commit()
    run_migrations(url)
    rules = ("SELECT permission_code, client_id, division_kind, division_id, effect FROM role_permissions WHERE role_id = {} "
             "ORDER BY permission_code, effect")
    with engine.connect() as conn:
        for new, like in ((ACCA, 5), (ACCA_SUP, 4)):
            rows = [tuple(r) for r in conn.execute(sa.text(rules.format(new)))]
            assert rows and rows == [tuple(r) for r in conn.execute(sa.text(rules.format(like)))]
    run_migrations(url, "0053", "downgrade")
    with engine.connect() as conn:
        assert conn.scalar(sa.text("SELECT count(*) FROM roles WHERE id > 7")) == 0
    engine.dispose()
