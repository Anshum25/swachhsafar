"""Role rights > Reports: which reports a role has in an office or a station (one right per report, 0053)."""

import pytest
import sqlalchemy as sa

from app.models import RolePermission
from app.security.catalog import REPORT_RIGHTS, SUPER_ADMIN_FIRST
from app.timeutil import today_ist

API = "/api/v1"
MANAGER, JANITOR = 3, 5
FULL = "reports.journey_full"
FORMS = "reports.feedback_forms"  # the official-format forms are drawn from the feedback sheets
# Every report endpoint and the rights that open it.
ENDPOINTS = {
    "/reports/attendance-summary": {"reports.attendance_summary", FULL},
    "/reports/attendance": {"reports.attendance_summary"},
    "/reports/feedback-sheets": {"reports.passenger_feedback", FULL, FORMS},
    "/reports/feedback/passenger": {"reports.passenger_feedback"},
    "/reports/feedback-targets": {"reports.passenger_feedback"},
    "/reports/railway-feedback-sheets": {"reports.railway_feedback", FULL, FORMS},
    "/reports/feedback/railway": {"reports.railway_feedback"},
    "/reports/inspection-list": {"reports.inspection_list", FULL},
    "/reports/psi-statement": {"reports.psi_statement", FULL},
    "/reports/journey-report": {"reports.journey_summary", FULL},
    "/reports/inspections": {"reports.inspections"},
    "/reports/psi": {"reports.psi"},
    "/reports/psi/questions": {"reports.psi"},
    "/reports/feedback-verification": {"reports.verification"},
    "/reports/timetable-sync": {"reports.timetables"},
    "/reports/complaints": {"reports.complaints"},
    "/reports/inventory": {"reports.inventory"},
    "/reports/station-activities": {"reports.station_activities"},
}


def _bulk(world, changes, who="sa", **scope):
    return world.client.put(f"{API}/permissions/grants/bulk", headers=world.h(who),
                            json=dict(changes=changes, **{k: str(v) for k, v in scope.items()}))


def _only(world, *keep, role=MANAGER, **scope):
    r = _bulk(world, [dict(role_id=role, permission_code=c, effect="allow" if c in keep else "deny") for c in REPORT_RIGHTS], **scope)
    assert r.status_code == 200, r.text


def _status(world, path, who="manager"):
    day = str(today_ist())
    params = {"date_from": day, "date_to": day}
    if path.endswith("timetable-sync"):
        params = {}
    if path.endswith("station-activities"):
        params["activity_type"] = "garbage"
    r = world.client.get(API + path, headers=world.h(who), params=params)
    # 409: allowed, but the test office has no PSI weights.
    return 403 if r.status_code == 403 else 200 if r.status_code in (200, 409) else r.status_code


def _perms(world, who, division):
    return set(world.client.get(f"{API}/auth/me", headers=world.h(who)).json()["divisions"][str(division.id)])


def test_every_report_is_allowed_until_someone_chooses(world):
    assert set(REPORT_RIGHTS) - SUPER_ADMIN_FIRST <= _perms(world, "manager", world.a)
    assert {path: _status(world, path) for path in ENDPOINTS} == dict.fromkeys(ENDPOINTS, 200)


@pytest.mark.parametrize("code", list(REPORT_RIGHTS))
def test_a_report_opens_only_with_its_right(world, code):
    _only(world, code, client_id=world.a.client_id)
    got = {path: _status(world, path) for path in ENDPOINTS}
    assert got == {path: 200 if code in rights else 403 for path, rights in ENDPOINTS.items()}


def test_one_station_may_have_other_reports_than_its_office(world):
    _only(world, "reports.psi", "reports.complaints", client_id=world.a.client_id)
    assert _perms(world, "manager", world.a) & set(REPORT_RIGHTS) == {"reports.psi", "reports.complaints"}
    _bulk(world, [dict(role_id=MANAGER, permission_code="reports.inventory", effect="allow"),
                  dict(role_id=MANAGER, permission_code="reports.psi", effect="deny")], division_id=world.a.id)
    assert _perms(world, "manager", world.a) & set(REPORT_RIGHTS) == {"reports.inventory", "reports.complaints"}
    # null: back to what the office says
    r = _bulk(world, [dict(role_id=MANAGER, permission_code="reports.psi", effect=None)], division_id=world.a.id)
    assert r.json() == {"changed": 1} and "reports.psi" in _perms(world, "manager", world.a)


def test_without_see_reports_no_report_is_open(world):
    assert not _perms(world, "jan", world.a) & set(REPORT_RIGHTS)
    assert _status(world, "/reports/attendance-summary", "jan") == 403
    _bulk(world, [dict(role_id=JANITOR, permission_code="reports.read", effect="allow")], client_id=world.a.client_id)
    assert set(REPORT_RIGHTS) - SUPER_ADMIN_FIRST <= _perms(world, "jan", world.a)


def test_a_report_being_tried_is_the_super_admins_until_given(world):
    assert FORMS in _perms(world, "sa", world.a)
    for who in ("admin", "manager", "contractor"):
        assert FORMS not in _perms(world, who, world.a), who
    _bulk(world, [dict(role_id=MANAGER, permission_code=FORMS, effect="allow")], client_id=world.a.client_id)
    assert FORMS in _perms(world, "manager", world.a)



def test_feedback_forms_shows_only_in_offices_given_it_even_to_the_super_admin(world):
    """Its own module (0072), ticked per office in Clients & Credits: an office without it does not see the report,
    the Super Admin included (who otherwise sees every module); the office's other reports are untouched."""
    _bulk(world, [dict(role_id=MANAGER, permission_code=FORMS, effect="allow")], client_id=world.a.client_id)
    mods = [m for m in world.client.get(f"{API}/clients/{world.a.client_id}", headers=world.h("sa")).json()["enabled_modules"]
            if m != "feedback_forms"]
    r = world.client.put(f"{API}/clients/{world.a.client_id}/modules", headers=world.h("sa"), json={"enabled_modules": mods})
    assert r.status_code == 200, r.text
    for who in ("sa", "manager"):
        perms = _perms(world, who, world.a)
        assert FORMS not in perms, who
        assert "reports.passenger_feedback" in perms, who
    r = world.client.put(f"{API}/clients/{world.a.client_id}/modules", headers=world.h("sa"),
                         json={"enabled_modules": [*mods, "feedback_forms"]})
    assert r.status_code == 200, r.text
    assert FORMS in _perms(world, "sa", world.a) and FORMS in _perms(world, "manager", world.a)

def test_saving_several_rights_is_the_super_admins_and_all_or_nothing(world, db):
    good = dict(role_id=MANAGER, permission_code="reports.psi", effect="deny")
    assert _bulk(world, [good], who="admin", client_id=world.a.client_id).status_code == 403
    assert _bulk(world, [good]).status_code == 422  # whose?
    assert _bulk(world, [good], client_id=world.a.client_id, division_id=world.a.id).status_code == 422
    assert _bulk(world, [good, good | dict(permission_code="reports.nope")], client_id=world.a.client_id).status_code == 404
    assert _bulk(world, [good, good | dict(role_id=1)], client_id=world.a.client_id).status_code == 422
    count = sa.select(sa.func.count()).select_from(RolePermission).where(RolePermission.client_id == world.a.client_id)
    assert db.scalar(count) == 0
    assert _bulk(world, [good], client_id=world.a.client_id).json() == {"changed": 1}
    assert _bulk(world, [good], client_id=world.a.client_id).json() == {"changed": 0}


def test_0053_gives_every_role_every_report(request, tmp_path):
    from tests.conftest import SQLITE, run_migrations

    if SQLITE:
        url = f"sqlite:///{(tmp_path / 'pre0053.db').as_posix()}"
    else:
        server, url_for = request.getfixturevalue("pg")
        server.psql("DROP DATABASE IF EXISTS swachh_pre0053 WITH (FORCE);")
        server.psql("CREATE DATABASE swachh_pre0053;")
        url = url_for("swachh_pre0053")
    run_migrations(url, "0052")
    engine = sa.create_engine(url)
    like = "LIKE 'reports.%' AND {0} <> 'reports.read'"
    with engine.begin() as conn:  # 0002 seeded today's catalog: take the new rights out, as on a real older database
        conn.execute(sa.text("DELETE FROM role_permissions WHERE permission_code " + like.format("permission_code")))
        conn.execute(sa.text("DELETE FROM permissions WHERE code " + like.format("code")))
    run_migrations(url)
    with engine.connect() as conn:
        rows = conn.execute(sa.text("SELECT role_id, permission_code FROM role_permissions WHERE effect = 'allow' AND permission_code "
                                    + like.format("permission_code"))).all()
        # The Employee (0059) works outside Reports, so it was never given them.
        roles = [r for r in conn.scalars(sa.text("SELECT id FROM roles")).all() if r != 10]
        # A report being tried out (0066) is the Super Admin's alone.
        want = [(r, c) for r in roles for c in REPORT_RIGHTS if c not in SUPER_ADMIN_FIRST]
        want += [(1, c) for c in SUPER_ADMIN_FIRST]
        assert sorted(tuple(r) for r in rows) == sorted(want)
    run_migrations(url, "0052", "downgrade")
    with engine.connect() as conn:
        assert conn.scalar(sa.text("SELECT count(*) FROM permissions WHERE code " + like.format("code"))) == 0
    engine.dispose()
