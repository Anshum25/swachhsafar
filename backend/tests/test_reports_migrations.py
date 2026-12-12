import uuid
from datetime import timedelta

from sqlalchemy import create_engine, inspect, select, update

from app.models import Question
from app.timeutil import today_ist
from tests.conftest import run_migrations
from tests.factories import now_iso, upload
from app.providers.external import PnrPassenger, PnrResult
from tests.test_feedback import ratings, start, verified_feedback

API = "/api/v1"


def _punch(world, employee, stage):
    return world.client.post(f"{API}/attendance", headers=world.h("sup"), json=dict(
        id=str(uuid.uuid4()), journey_id=world.journey["id"], employee_id=str(world.users[employee].id), stage=stage,
        device_timestamp=now_iso(), latitude=23.1, longitude=79.9,
        photo_media_id=upload(world.client, world.sup, world.a.id, "attendance_photo")))


def _complete(world, fakes, pnr, mobile, values):
    fb = verified_feedback(world, fakes, pnr=pnr, mobile=mobile)
    body = {"ratings": [{**r, "value": v} for r, v in zip(ratings(world), values)]}
    assert world.client.post(f"{API}/feedback/passenger/{fb['id']}/complete", headers=world.h("sup"), json=body).status_code == 200


def test_attendance_report_and_summary(world):
    for stage in range(1, 7):
        assert _punch(world, "jan", stage).status_code == 201
    _punch(world, "sup", 1)
    today = str(today_ist())
    rows = world.client.get(f"{API}/reports/attendance", params={"date_from": today, "date_to": today},
                            headers=world.h("manager")).json()
    by_label = {r["label"]: r for r in rows}
    assert by_label["Jan (AAA-jan)"]["records"] == 6 and by_label["Jan (AAA-jan)"]["stages"] == {str(s): 1 for s in range(1, 7)}
    assert by_label["Sup (AAA-sup)"]["records"] == 1
    journey_rows = world.client.get(f"{API}/reports/attendance", params={"date_from": today, "date_to": today, "group_by": "journey"},
                                    headers=world.h("manager")).json()
    assert len(journey_rows) == 1 and journey_rows[0]["records"] == 7
    summary = world.client.get(f"{API}/journeys/{world.journey['id']}/summary", headers=world.h("manager")).json()
    assert (summary["staff_allocated"], summary["attendance_records"], summary["staff_fully_attended"]) == (2, 7, 1)
    assert world.client.get(f"{API}/reports/attendance", params={"date_from": today, "date_to": today},
                            headers=world.h("jan")).status_code == 403
    assert world.client.get(f"{API}/reports/attendance", params={"date_from": today, "date_to": today, "division_id": str(world.a.id)},
                            headers=world.h("manager_b")).status_code == 403


def test_inspection_completion_report(world):
    for phase in ("B", "A"):
        world.client.post(f"{API}/inspections", headers=world.h("sup"), json=dict(
            id=str(uuid.uuid4()), journey_id=world.journey["id"], coach_code="B1", day=1, round=1, phase=phase,
            device_timestamp=now_iso(), latitude=1, longitude=1,
            photo_media_id=upload(world.client, world.sup, world.a.id, "inspection_photo")))
    today = str(today_ist())
    params = {"date_from": today, "date_to": today}
    [journey_row] = world.client.get(f"{API}/reports/inspections", params=params, headers=world.h("manager")).json()
    assert (journey_row["required"], journey_row["done"], journey_row["completion_pct"]) == (8, 2, 25.0)  # not day-wise: coaches x rounds x phases
    coach_rows = world.client.get(f"{API}/reports/inspections", params={**params, "coach_wise": True}, headers=world.h("manager")).json()
    assert {r["coach_code"]: r["done"] for r in coach_rows} == {"B1": 2, "S1": 0}


def test_feedback_report_and_psi(world, fakes, db):
    _complete(world, fakes, "1111111111", "9111111111", [5, 3])
    _complete(world, fakes, "2222222222", "9222222222", [3, 1])
    today = str(today_ist())
    params = {"date_from": today, "date_to": today}
    rep = world.client.get(f"{API}/reports/feedback/passenger", params=params, headers=world.h("manager")).json()
    assert rep["total"] == 2 and rep["by_status"] == {"completed": 2} and (rep["scale_min"], rep["scale_max"]) == (1, 5)
    assert [q["average"] for q in rep["questions"]] == [4.0, 2.0, None]

    # no weights set: every question counts equally. (4-1)/4 = 0.75 and (2-1)/4 = 0.25; question 3 has no
    # responses -> excluded
    [row] = world.client.get(f"{API}/reports/psi", params=params, headers=world.h("manager")).json()
    assert row["responses"] == 2 and row["psi"] == 50.0
    qs = world.client.get(f"{API}/reports/psi/questions", params=params, headers=world.h("manager")).json()
    assert (qs["weighting"], qs["responses"], qs["psi"]) == ("equal", 2, 50.0)
    assert [(q["score"], q["weight_share"], q["contribution"], q["points_lost"]) for q in qs["questions"]] == [
        (75.0, 50.0, 37.5, 12.5), (25.0, 50.0, 12.5, 37.5), (None, None, None, None)]

    bank = uuid.UUID(world.passenger_bank["id"])
    for position, weight in ((1, 3), (2, 1), (3, 1)):
        db.execute(update(Question).where(Question.bank_id == bank, Question.position == position).values(psi_weight=weight))
    db.commit()
    [row] = world.client.get(f"{API}/reports/psi", params=params, headers=world.h("manager")).json()
    assert row["psi"] == 62.5  # (3 * 0.75 + 1 * 0.25) / 4
    qs = world.client.get(f"{API}/reports/psi/questions", params=params, headers=world.h("manager")).json()
    assert (qs["weighting"], qs["psi"]) == ("configured", 62.5)
    assert [q["contribution"] for q in qs["questions"]] == [56.25, 6.25, None]

    # half the weights set: equal weights again, not a mix
    db.execute(update(Question).where(Question.bank_id == bank, Question.position == 3).values(psi_weight=None))
    db.commit()
    assert world.client.get(f"{API}/reports/psi", params=params, headers=world.h("manager")).json()[0]["psi"] == 50.0


def test_feedback_sheet_and_stored_ticket(world, fakes):
    _complete(world, fakes, "1111111111", "9111111111", [5, 3])
    _complete(world, fakes, "2222222222", "9222222222", [3, 1])
    # a full ticket line, as RailRadar / RapidAPI return it: the PNR check stores it field by field
    fakes[2].results["3333333333"] = PnrResult(
        found=True, train_number="12001", train_name="MOOK MATI EXP", coach_ids=frozenset({"B1"}), journey_class="3A",
        chart_status="Chart Prepared", source="rapidapi",
        passengers=(PnrPassenger(serial=1, status="CNF", coach="B1", berth_no=17, berth_code="SL", status_text=None),))
    fb = start(world, pnr="3333333333", mobile="9333333333").json()
    r = world.client.post(f"{API}/feedback/passenger/{fb['id']}/verify-pnr", headers=world.h("sup")).json()
    assert (r["pnr_status"], r["pnr_train_name"], r["pnr_class"], r["pnr_booking_status"], r["pnr_coach"],
            r["pnr_berth_no"], r["pnr_berth_code"], r["pnr_chart_prepared"], r["pnr_source"]) == (
        "valid", "MOOK MATI EXP", "3A", "CNF/B1/17/SL", "B1", 17, "SL", True, "rapidapi")

    sheet = world.client.get(f"{API}/reports/feedback-sheet", params={"journey_id": world.journey["id"]},
                             headers=world.h("manager")).json()
    assert sheet["responses"] == 2 and sheet["weighting"] == ["equal"]  # the third is not completed yet
    b1 = next(row for row in sheet["rows"] if row["coach_code"] == "B1")
    first, second = b1["days"]["1"]
    # PSI of one feedback: ratings 5 and 3 on 1-5 -> (1.0 + 0.5) / 2; total = the ratings given
    assert (first["psi"], [q["score"] for q in first["scores"]], first["total"]) == (75.0, [1.0, 0.5], 8)
    assert (second["psi"], second["total"]) == (25.0, 4)
    # The answer pop-up: each question with all its faces and the one given (ratings 5 and 3 on 1-5).
    assert [(x["position"], x["answer_type"], len(x["options"]), x["picked"]) for x in first["answers"]] == [
        (1, "rating", 5, [4]), (2, "rating", 5, [2])]
    assert all(x["question"] for x in first["answers"])
    # the report shows the passenger's full number (people with reports.read), the masked one is kept too
    assert first["mobile_masked"] == "91XXXXXX11" and first["mobile"].endswith("11") and len(first["mobile"]) == 10
    assert (b1["responses"], b1["total"], b1["psi"]) == (2, 12, 50.0) and sheet["psi"] == 50.0
    assert world.client.get(f"{API}/reports/feedback-sheet", params={"journey_id": world.journey["id"]},
                            headers=world.h("jan")).status_code in (403, 404)

    # The Passenger feedback report follows the report filters: every journey of the period with feedback,
    # one train's, or one journey; a filter with no feedback gives an empty list.
    period = {"date_from": (today_ist() - timedelta(days=7)).isoformat(), "date_to": today_ist().isoformat()}
    sheets = lambda **q: world.client.get(f"{API}/reports/feedback-sheets", params={**period, **q},  # noqa: E731
                                          headers=world.h("manager")).json()
    assert [x["journey_id"] for x in sheets()] == [world.journey["id"]]
    assert [x["journey_id"] for x in sheets(train_id=world.train["id"])] == [world.journey["id"]]
    assert sheets(journey_id=world.journey["id"])[0]["responses"] == 2
    other = world.create_train(train_no="19999")
    assert sheets(train_id=other["id"]) == []


def test_feedback_reports_have_a_column_per_feedback_asked_for(world, fakes, db):
    """Train Master asks 2 feedbacks a coach in the one direction: D1 and D2, the first taken in D1, the second in
    D2, whatever the number of journey days. Each shows its own PSI; the total is out of all of them."""
    from app.models import Train
    t = db.get(Train, uuid.UUID(world.train["id"]))
    t.feedback_round_target = 2
    db.commit()
    q = dict(date_from=str(today_ist()), date_to=str(today_ist()), journey_id=world.journey["id"])
    get = lambda path, **kw: world.client.get(f"{API}/reports/{path}", params=kw, headers=world.h("manager")).json()  # noqa: E731
    b1 = lambda rows: next(r for r in rows if r["coach_code"] == "B1")  # noqa: E731
    _complete(world, fakes, "1111111111", "9111111111", [5, 3])
    sheet = get("feedback-sheet", journey_id=world.journey["id"])
    assert sheet["days"] == 2 and [len(b1(sheet["rows"])["days"][d]) for d in "12"] == [1, 0]
    psi = get("psi-statement", **q)
    assert psi["days"] == ["1", "2"] and b1(psi["journeys"][0]["coaches"])["psi"] == {"1": 75.0, "2": None}
    assert b1(psi["journeys"][0]["coaches"])["average"] == 37.5

    _complete(world, fakes, "2222222222", "9222222222", [3, 1])
    sheet = get("feedback-sheet", journey_id=world.journey["id"])
    assert [[e["psi"] for e in b1(sheet["rows"])["days"][d]] for d in "12"] == [[75.0], [25.0]]
    row = b1(get("psi-statement", **q)["journeys"][0]["coaches"])
    assert (row["psi"], row["average"]) == ({"1": 75.0, "2": 25.0}, 50.0)


def test_report_columns_up_then_down():
    from datetime import datetime
    from types import SimpleNamespace as NS

    from app.services.feedback_plan import report_columns

    day = lambda n, direction: NS(journey_day=n, direction=direction, train_nos="")  # noqa: E731
    j = NS(operational_days=5, legs=[NS(direction=1), NS(direction=2)],
           feedback_targets=[day(1, 1), day(2, 1), day(3, 3), day(4, 2), day(5, 2)])
    n = iter(range(100))
    fb = lambda d, coach="A1", direction=None: NS(id=next(n), journey_day=d, coach_code=coach, direction=direction,  # noqa: E731
                                                  device_timestamp=datetime(2026, 12, 6 + d))
    rows = [fb(1), fb(2), fb(4), fb(5), fb(5, "B1"), fb(1, "B1")]
    assert report_columns(j, rows, 2) == (4, {0: 1, 1: 2, 2: 3, 3: 4, 4: 3, 5: 1})
    # Day 3 runs both trains: Up first, then Down; a checked ticket names the direction.
    turn = [fb(3), fb(3), fb(3), fb(3, "B1", 2)]
    assert list(report_columns(j, turn, 2)[1].values()) == [1, 2, 3, 3]
    # More than asked for: the direction's last column. No number asked for: the journey days.
    assert list(report_columns(j, [fb(1), fb(1), fb(1)], 2)[1].values()) == [1, 2, 2]
    assert report_columns(j, [fb(4)], 0)[0] == 5 and list(report_columns(j, [fb(4)], 0)[1].values()) == [4]


def test_dashboard_and_complaint_report(world):
    dash = world.client.get(f"{API}/dashboard/divisions/{world.a.id}", headers=world.h("manager")).json()
    assert dash["journeys_active"] == 1 and dash["complaints_open"] == 0
    assert world.client.get(f"{API}/dashboard/divisions/{world.a.id}", headers=world.h("sup")).status_code == 403
    _punch(world, "jan", 1)
    points = world.client.get(f"{API}/dashboard/divisions/{world.a.id}/map", params={"kind": "attendance"}, headers=world.h("manager")).json()
    assert len(points) == 1 and points[0]["stage"] == 1
    today = str(today_ist())
    rep = world.client.get(f"{API}/reports/complaints", params={"date_from": today, "date_to": today}, headers=world.h("manager")).json()
    assert rep == {"total": 0, "by_status": {}, "overdue": 0, "by_category": [], "avg_resolution_hours": None}


def test_create_journey_failure_rolls_back(world, db):
    from app.models import Journey, StaffAllocation

    before = (db.scalar(select(Journey.id).limit(1)), len(db.scalars(select(StaffAllocation)).all()))
    r = world.client.post(f"{API}/journeys", headers=world.h("manager"), json=dict(
        division_id=str(world.a.id), train_id=world.train["id"], journey_date=str(today_ist()),
        supervisor_id=str(world.sup.id), staff_ids=[str(world.jan2.id), str(world.manager.id)]))
    assert r.status_code == 422
    assert len(db.scalars(select(StaffAllocation)).all()) == before[1]


def test_migrations_downgrade_and_upgrade(pg):
    server, url_for = pg
    server.psql("DROP DATABASE IF EXISTS swachh_migrate WITH (FORCE);")
    server.psql("CREATE DATABASE swachh_migrate;")
    url = url_for("swachh_migrate")
    run_migrations(url)
    engine = create_engine(url)
    assert "inspections" in inspect(engine).get_table_names()
    run_migrations(url, "base", "downgrade")
    assert set(inspect(engine).get_table_names()) <= {"alembic_version"}
    run_migrations(url)
    with engine.connect() as conn:
        assert conn.exec_driver_sql("SELECT count(*) FROM roles").scalar() == 10  # six of 0002, Division Manager (0039), two ACCA roles (0054), Employee (0059)
    engine.dispose()


def test_0011_grants_a_database_created_before_the_client_permissions(pg):
    """Production was migrated before clients.* and credits.manage existed, so 0011 has to insert their
    grants itself. A fresh test database already has them from 0002's catalog snapshot and skips that
    branch, which is how a bulk_insert that could not run on PostgreSQL got as far as the server."""
    server, url_for = pg
    server.psql("DROP DATABASE IF EXISTS swachh_pre0011 WITH (FORCE);")
    server.psql("CREATE DATABASE swachh_pre0011;")
    url = url_for("swachh_pre0011")
    run_migrations(url, "0010")
    engine = create_engine(url)
    new_codes = "('clients.read', 'clients.manage', 'credits.manage')"
    with engine.begin() as conn:
        conn.exec_driver_sql(f"DELETE FROM role_permissions WHERE permission_code IN {new_codes}")
        conn.exec_driver_sql(f"DELETE FROM permissions WHERE code IN {new_codes}")

    run_migrations(url)

    with engine.connect() as conn:
        grants = set(conn.exec_driver_sql(
            "SELECT role_id, permission_code FROM role_permissions "
            f"WHERE division_id IS NULL AND permission_code IN {new_codes} AND created_at IS NOT NULL").all())
    assert grants == {(1, "clients.read"), (1, "clients.manage"), (1, "credits.manage"), (2, "clients.read")}
    engine.dispose()


def test_0018_moves_general_coaches_to_their_own_class(pg):
    """General coaches saved as NON_AC become GEN, coaches typed with the wrong class get the one their code
    says, and every question keeps asking General coaches what it asked them as Non-AC coaches."""
    server, url_for = pg
    server.psql("DROP DATABASE IF EXISTS swachh_pre0018 WITH (FORCE);")
    server.psql("CREATE DATABASE swachh_pre0018;")
    url = url_for("swachh_pre0018")
    run_migrations(url, "0017")
    engine = create_engine(url)
    bank, train = uuid.uuid4(), uuid.uuid4()
    with engine.begin() as conn:
        conn.exec_driver_sql("SET session_replication_role = replica")  # coach rows without their train
        conn.exec_driver_sql(
            "INSERT INTO question_banks (id, division_id, audience, name, scale_min, scale_max, is_active) "
            f"VALUES ('{bank}', NULL, 'passenger', 'P', 1, 5, false)")
        for pos, ac, non_ac in ((1, True, True), (2, True, False)):
            conn.exec_driver_sql(
                "INSERT INTO questions (id, bank_id, position, text_en, applies_ac, applies_non_ac, required) "
                f"VALUES ('{uuid.uuid4()}', '{bank}', {pos}, 'Q{pos}', {ac}, {non_ac}, true)")
        for pos, (code, cls) in enumerate((("B1", "AC"), ("S1", "NON_AC"), ("GEN", "NON_AC"), ("GEN2", "NON_AC"),
                                           ("UR1", "NON_AC"), ("B2", "NON_AC"), ("S2", "AC"), ("BHJ", "AC"),
                                           ("PC", "NON_AC")), 1):
            conn.exec_driver_sql(
                "INSERT INTO train_coaches (id, train_id, code, classification, position) "
                f"VALUES ('{uuid.uuid4()}', '{train}', '{code}', '{cls}', {pos})")

    run_migrations(url)

    with engine.connect() as conn:
        # Only this test's bank: later migrations (0048) seed a default bank of their own.
        assert conn.exec_driver_sql(
            f"SELECT position, applies_gen FROM questions WHERE bank_id = '{bank}' ORDER BY position").all() == [
            (1, True), (2, False)]
        assert dict(conn.exec_driver_sql("SELECT code, classification FROM train_coaches").all()) == {
            "B1": "AC", "S1": "NON_AC", "GEN": "GEN", "GEN2": "GEN", "UR1": "GEN", "B2": "AC", "S2": "NON_AC",
            "BHJ": "AC", "PC": "NON_AC"}
    run_migrations(url, "0017", "downgrade")
    with engine.connect() as conn:
        assert {c for (c,) in conn.exec_driver_sql("SELECT DISTINCT classification FROM train_coaches")} == {"AC", "NON_AC"}
    engine.dispose()


def test_0048_adds_the_obhs_questions_without_replacing_an_active_bank(pg):
    """The seven OBHS questions arrive as a default passenger bank (General coaches get the Non-AC ones).
    A default bank already in use stays active; the new one waits for Super Admin to activate it."""
    server, url_for = pg
    server.psql("DROP DATABASE IF EXISTS swachh_pre0048 WITH (FORCE);")
    server.psql("CREATE DATABASE swachh_pre0048;")
    url = url_for("swachh_pre0048")
    run_migrations(url, "0047")
    engine = create_engine(url)
    with engine.begin() as conn:
        conn.exec_driver_sql(
            "INSERT INTO question_banks (id, division_id, audience, name, scale_min, scale_max, is_active) "
            f"VALUES ('{uuid.uuid4()}', NULL, 'passenger', 'Office bank', 1, 5, true)")

    run_migrations(url, "0048")

    with engine.connect() as conn:
        assert conn.exec_driver_sql("SELECT name, is_active FROM question_banks ORDER BY name").all() == [
            ("OBHS passenger feedback", False), ("Office bank", True)]
        assert conn.exec_driver_sql(
            "SELECT q.position, q.applies_ac, q.applies_non_ac, q.applies_gen FROM questions q "
            "JOIN question_banks b ON b.id = q.bank_id WHERE b.name = 'OBHS passenger feedback' ORDER BY q.position").all() == [
            (1, True, False, False), (2, True, False, False), (3, True, False, False), (4, True, False, False),
            (5, False, True, True), (6, False, True, True), (7, True, True, True)]
    run_migrations(url, "0047", "downgrade")
    with engine.connect() as conn:
        assert conn.exec_driver_sql("SELECT name FROM question_banks").all() == [("Office bank",)]
    engine.dispose()


def test_0056_copies_the_passenger_banks_in_use_for_railway_officials(request, tmp_path):
    """Every active passenger bank gets an active railway bank with the same questions, where none is in use yet."""
    from sqlalchemy import select
    from sqlalchemy.orm import Session

    from app.models import Client, Question, QuestionBank
    from tests.conftest import SQLITE
    from tests.factories import make_division_row

    if SQLITE:
        url = f"sqlite:///{(tmp_path / 'pre0056.db').as_posix()}"
    else:
        server, url_for = request.getfixturevalue("pg")
        server.psql("DROP DATABASE IF EXISTS swachh_pre0056 WITH (FORCE);")
        server.psql("CREATE DATABASE swachh_pre0056;")
        url = url_for("swachh_pre0056")
    run_migrations(url, "0055")
    engine = create_engine(url)

    def bank(d, audience, name, active=True):
        return QuestionBank(division_id=d.id, audience=audience, name=name, scale_min=1, scale_max=2, is_active=active,
                            option_labels=["Poor", "Good"], option_scores=[0.5, 1], questions=[
                                Question(position=1, text_en="Toilets", text_hi="T", applies_ac=True, applies_non_ac=False, applies_gen=False, psi_weight=2),
                                Question(position=2, text_en="Why", applies_ac=False, required=False, answer_type="choice", options=["a", "b"])])

    # Today's models write columns later migrations add (train_id 0067, remarks_on_not_attended 0069,
    # clients.feedback_forms 0073): lend them to
    # the 0055 tables while the rows go in, and take them away again before migrating on, so 0056 sees them as they were.
    from sqlalchemy import inspect as sa_inspect
    later = []
    for model in (QuestionBank, Question, Client):
        table = model.__table__.name
        have = {c["name"] for c in sa_inspect(engine).get_columns(table)}
        later += [(table, c) for c in model.__table__.columns if c.name not in have]
    with engine.begin() as conn:
        for table, c in later:
            conn.exec_driver_sql(f"ALTER TABLE {table} ADD COLUMN {c.name} {c.type.compile(engine.dialect)}")
    with Session(engine) as db:
        korba, durg, own = (make_division_row(db, c) for c in ("KRBA", "DURG", "OWN"))
        db.add_all([bank(korba, "passenger", "OBHS passenger feedback"), bank(durg, "passenger", "Station questions"),
                    bank(durg, "passenger", "Old passenger", active=False),
                    bank(own, "passenger", "Own passenger"), bank(own, "railway", "Own railway")])
        db.commit()
        korba, durg, own = korba.id, durg.id, own.id
    with engine.begin() as conn:
        for table, c in later:
            conn.exec_driver_sql(f"ALTER TABLE {table} DROP COLUMN {c.name}")
    run_migrations(url)

    def shape(b):
        return (b.scale_min, b.scale_max, b.option_labels, b.option_scores, [
            (q.position, q.text_en, q.text_hi, q.applies_ac, q.applies_non_ac, q.applies_gen, q.required, q.psi_weight, q.answer_type, q.options)
            for q in b.questions])

    with Session(engine) as db:
        rows = {(b.division_id, b.audience): b for b in db.scalars(select(QuestionBank).where(QuestionBank.is_active.is_(True)))}
        assert {k[0]: b.name for k, b in rows.items() if k[1] == "railway"} == {
            None: "OBHS railway official feedback", korba: "OBHS railway official feedback",
            durg: "Station questions (railway official)", own: "Own railway"}
        for d in (None, korba, durg):
            assert shape(rows[d, "railway"]) == shape(rows[d, "passenger"])
        assert len(rows[None, "railway"].questions) == 7
    run_migrations(url, "0055", "downgrade")
    with Session(engine) as db:
        assert db.scalars(select(QuestionBank.name).where(QuestionBank.audience == "railway")).all() == ["Own railway"]
    run_migrations(url)
    engine.dispose()


def test_0020_gives_saved_coaches_the_class_their_code_now_says(pg):
    server, url_for = pg
    server.psql("DROP DATABASE IF EXISTS swachh_pre0020 WITH (FORCE);")
    server.psql("CREATE DATABASE swachh_pre0020;")
    url = url_for("swachh_pre0020")
    run_migrations(url, "0019")
    engine = create_engine(url)
    train = uuid.uuid4()
    with engine.begin() as conn:
        conn.exec_driver_sql("SET session_replication_role = replica")  # coach rows without their train
        for pos, (code, cls) in enumerate((("J1", "NON_AC"), ("G1", "NON_AC"), ("HB1", "NON_AC"), ("SLRD", "NON_AC"),
                                           ("DV1", "AC"), ("BHJ", "AC"), ("B1", "AC")), 1):
            conn.exec_driver_sql(
                "INSERT INTO train_coaches (id, train_id, code, classification, position) "
                f"VALUES ('{uuid.uuid4()}', '{train}', '{code}', '{cls}', {pos})")
    run_migrations(url)
    with engine.connect() as conn:
        assert dict(conn.exec_driver_sql("SELECT code, classification FROM train_coaches").all()) == {
            "J1": "AC", "G1": "AC", "HB1": "AC", "SLRD": "GEN", "DV1": "NON_AC", "BHJ": "AC", "B1": "AC"}
    engine.dispose()


def test_face_scores_set_what_each_rating_is_worth_in_reports(world, fakes, db):
    from app.models import QuestionBank

    _complete(world, fakes, "1111111111", "9111111111", [5, 3])
    _complete(world, fakes, "2222222222", "9222222222", [3, 1])
    bank = uuid.UUID(world.passenger_bank["id"])
    db.execute(update(QuestionBank).where(QuestionBank.id == bank).values(option_scores=[0.2, 0.4, 0.6, 0.8, 1.0]))
    db.commit()
    params = {"date_from": str(today_ist()), "date_to": str(today_ist())}
    # Poor 0.2 ... Excellent 1 on the 1-5 scale: question 1 (1.0 + 0.6) / 2 = 0.8, question 2 (0.6 + 0.2) / 2 = 0.4
    [row] = world.client.get(f"{API}/reports/psi", params=params, headers=world.h("manager")).json()
    assert row["psi"] == 60.0
    qs = world.client.get(f"{API}/reports/psi/questions", params=params, headers=world.h("manager")).json()
    assert [q["score"] for q in qs["questions"]] == [80.0, 40.0, None] and qs["psi"] == 60.0
    rep = world.client.get(f"{API}/reports/feedback/passenger", params=params, headers=world.h("manager")).json()
    assert [q["average"] for q in rep["questions"]] == [4.2, 2.6, None]
    sheet = world.client.get(f"{API}/reports/feedback-sheet", params={"journey_id": world.journey["id"]}, headers=world.h("manager"))
    assert sheet.status_code == 200, sheet.text
    entries = [e for r in sheet.json()["rows"] for d in r["days"].values() for e in d]
    assert sorted(e["psi"] for e in entries) == [40.0, 80.0]  # (0.6 + 0.2) / 2 and (1.0 + 0.6) / 2


def test_the_best_face_counts_100_even_when_its_score_is_below_1(world, fakes, db):
    from app.models import QuestionBank

    # Paper-form marks / 10: the best face is worth 0.5, the rest in proportion (0.1 -> 0.2, 0.3 -> 0.6).
    _complete(world, fakes, "1111111111", "9111111111", [5, 5])
    _complete(world, fakes, "2222222222", "9222222222", [3, 1])
    bank = uuid.UUID(world.passenger_bank["id"])
    db.execute(update(QuestionBank).where(QuestionBank.id == bank).values(option_scores=[0.1, 0.2, 0.3, 0.4, 0.5]))
    db.commit()
    sheet = world.client.get(f"{API}/reports/feedback-sheet", params={"journey_id": world.journey["id"]}, headers=world.h("manager"))
    entries = [e for r in sheet.json()["rows"] for d in r["days"].values() for e in d]
    assert sorted(e["psi"] for e in entries) == [40.0, 100.0]  # all best = 100; (0.6 + 0.2) / 2 = 40
    params = {"date_from": str(today_ist()), "date_to": str(today_ist())}
    [row] = world.client.get(f"{API}/reports/psi", params=params, headers=world.h("manager")).json()
    assert row["psi"] == 70.0


def test_face_scores_are_checked_when_a_bank_is_saved(world):
    def make(**kw):
        body = dict(division_id=str(world.a.id), audience="passenger", name="Scored bank", option_labels=["Bad", "Ok", "Great"],
                    questions=[dict(text_en="Clean?", applies_ac=True, applies_non_ac=True, required=True)], **kw)
        return world.client.post(f"{API}/feedback/question-banks", headers=world.h("admin"), json=body)

    r = make(option_scores=[0, 0.5, 1])
    assert r.status_code == 201, r.text
    assert r.json()["option_scores"] == [0.0, 0.5, 1.0]
    for bad in ([0, 1], [0, 0.5, 1.5], [-0.1, 0.5, 1]):
        assert make(option_scores=bad).status_code == 422, bad


def test_0072_gives_the_feedback_forms_module_to_smc_alone(request, tmp_path):
    """reports.feedback_forms moves to its own module, which OFF-003 (SMC) is given and no other office."""
    import sqlalchemy as sa

    from app.models import Client
    from tests.conftest import SQLITE

    if SQLITE:
        url = f"sqlite:///{(tmp_path / 'pre0072.db').as_posix()}"
    else:
        server, url_for = request.getfixturevalue("pg")
        server.psql("DROP DATABASE IF EXISTS swachh_pre0072 WITH (FORCE);")
        server.psql("CREATE DATABASE swachh_pre0072;")
        url = url_for("swachh_pre0072")
    run_migrations(url, "0071")
    engine = create_engine(url)
    offices = {"OFF-001": ["reports"], "OFF-002": ["reports", "feedback"], "OFF-003": ["reports", "feedback"]}
    with engine.begin() as conn:
        for office, mods in offices.items():
            conn.execute(sa.insert(Client.__table__).values(id=uuid.uuid4(), office_id=office, name=office, status="active",
                                                            enabled_modules=mods, credit_balance=0, credit_per_journey=0,
                                                            low_credit_threshold=0))
    run_migrations(url, "0072")

    def state():
        with engine.connect() as conn:
            got = {o: list(m) for o, m in conn.execute(sa.select(Client.__table__.c.office_id, Client.__table__.c.enabled_modules))}
            module = conn.scalar(sa.text("SELECT module FROM permissions WHERE code = 'reports.feedback_forms'"))
        return got, module

    assert state() == ({**offices, "OFF-003": ["reports", "feedback", "feedback_forms"]}, "feedback_forms")
    run_migrations(url, "0071", "downgrade")
    assert state() == (offices, "reports")
