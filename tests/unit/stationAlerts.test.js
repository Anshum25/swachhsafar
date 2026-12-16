// Station activity alerts: which alerts a user gets (planAlerts), when one fires (GPS near the previous halt,
// leaving it for an adjacent station, the timetable only when GPS cannot decide), what the device stores
// (v25 + alertTasks) and the browser runner. The GPS/fallback cases match the native AlertLogicTest.kt.
import { describe, expect, it } from 'vitest';
import {
  ALERT_RADIUS_M, GPS_STALE_MS, WATCH_AFTER_MS, WATCH_BEFORE_MS, fallbackDue, istEpoch, onFix, planAlerts, watching,
} from '../../src/services/stationAlerts.js';
import { computeAlerts, createWebAlertRunner } from '../../src/services/stationAlertsRuntime.js';
import { MIGRATIONS, runMigrations } from '../../src/database/migrations.js';
import { createMemoryDb } from '../helpers/memoryDb.js';
import { FIELD_PERMS, IDS, NOW, journeyOut, seededStore, uid } from '../helpers/operationalFixtures.js';

const NADIAD = { latitude: 22.694106, longitude: 72.855718 };
const PERMS = [...FIELD_PERMS, 'garbage.submit', 'garbage.read', 'watering.submit', 'watering.read'];
const meFor = (id = IDS.janitor1, perms = PERMS, modules = null) => ({
  user: { id }, divisions: { [IDS.division]: perms }, client: modules ? { modules } : null,
});
const JOURNEY = journeyOut(IDS.journey, '2026-11-04', '2026-11-05');

const task = (id, code, extra = {}) => ({
  id, journey_id: IDS.journey, activity_type: 'garbage', direction: 1, train_id: IDS.train, train_no: '12951', station_code: code,
  station_name: `${code} Jn`, seq: 1, planned_date: '2026-11-04', planned_arrival: '07:30', planned_departure: '07:35', is_active: true,
  prev_station_code: 'ND', prev_station_name: 'Nadiad Jn', prev_planned_date: '2026-11-04', prev_planned_arrival: '06:40',
  prev_planned_departure: '06:42', prev_latitude: NADIAD.latitude, prev_longitude: NADIAD.longitude, prev_is_task: false,
  updated_at: '2026-11-04T00:00:00Z', ...extra,
});
const AT_0640 = istEpoch('2026-11-04', '06:40');

async function migrateTo(db, version) {
  for (const m of MIGRATIONS.filter((x) => x.version <= version)) {
    const statements = m.prepare ? await m.prepare(db) : m.statements;
    await db.transaction([...statements.map((s) => (typeof s === 'string' ? { sql: s } : s)), { sql: `PRAGMA user_version = ${m.version}` }]);
  }
}

describe('planAlerts', () => {
  const plan = (tasks, { me = meFor(), journeys = [JOURNEY], now = AT_0640 - 3_600_000 } = {}) => planAlerts({ me, journeys, tasks, now });

  it('alerts near the halt before the station, at its planned time as the fallback', () => {
    const [a] = plan([task(uid(1), 'BRC')]);
    expect(a).toMatchObject({
      id: `${IDS.journey}:1:BRC`, journeyId: IDS.journey, activities: ['garbage'], stationCode: 'BRC', prevCode: 'ND',
      prevName: 'Nadiad Jn', ...NADIAD, radiusM: ALERT_RADIUS_M, trigger: 'arrive', fallbackAt: AT_0640,
      watchFrom: AT_0640 - WATCH_BEFORE_MS, watchUntil: AT_0640 + WATCH_AFTER_MS,
      title: 'BRC Jn is next: Garbage collection', url: `#/journeys/${IDS.journey}/activity/garbage`,
    });
    expect(a.body).toBe('Train 12951 is reaching Nadiad Jn. Get ready for garbage collection at BRC Jn.');
    expect(AT_0640).toBe(Date.parse('2026-11-04T01:10:00Z')); // 06:40 IST
  });

  it('one alert for both activities at the same station', () => {
    const alerts = plan([task(uid(1), 'BRC'), task(uid(2), 'BRC', { activity_type: 'watering' })]);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ activities: ['garbage', 'watering'], taskIds: [uid(1), uid(2)] });
    expect(alerts[0].title).toBe('BRC Jn is next: Garbage collection and Carriage watering');
  });

  it('waits for the train to leave a previous halt that is itself a station, using its departure time', () => {
    const [a] = plan([task(uid(1), 'BRC', { prev_is_task: true })]);
    expect(a).toMatchObject({ trigger: 'depart', fallbackAt: istEpoch('2026-11-04', '06:42') });
    expect(a.body).toMatch(/is leaving Nadiad Jn/);
  });

  it('only for crew who may capture that activity, on open journeys', () => {
    const t = task(uid(1), 'BRC');
    expect(plan([t], { me: meFor(uid(777)) })).toEqual([]);                                    // not on the crew
    expect(plan([t], { me: meFor(IDS.janitor1, [...FIELD_PERMS, 'garbage.read']) })).toEqual([]); // may only read
    expect(plan([t], { me: meFor(IDS.janitor1, PERMS, ['attendance', 'watering']) })).toEqual([]); // office lacks garbage
    expect(plan([t], { journeys: [{ ...JOURNEY, state: 'history' }] })).toEqual([]);
    expect(plan([t], { me: meFor(IDS.supervisor) })).toHaveLength(1);                         // the supervisor is crew
  });

  it('leaves out what cannot or need not alert', () => {
    expect(plan([task(uid(1), 'ADI', { prev_station_code: null })])).toEqual([]);              // a leg's first halt
    expect(plan([task(uid(1), 'BRC', { is_active: false })])).toEqual([]);
    expect(plan([task(uid(1), 'BRC', { prev_planned_arrival: null, prev_planned_departure: null, prev_latitude: null, prev_longitude: null })])).toEqual([]);
    expect(plan([task(uid(1), 'BRC')], { now: AT_0640 + WATCH_AFTER_MS + 1 })).toEqual([]);   // lapsed
  });

  it('GPS only, until the journey ends, when the halt has no planned time; timetable only without coordinates', () => {
    const [gps] = plan([task(uid(1), 'BRC', { prev_planned_arrival: null, prev_planned_departure: null })]);
    expect(gps).toMatchObject({ fallbackAt: null, watchUntil: Date.parse('2026-11-05T23:59:59+05:30') });
    const [clock] = plan([task(uid(1), 'BRC', { prev_latitude: null, prev_longitude: null })]);
    expect(clock).toMatchObject({ latitude: null, fallbackAt: AT_0640 });
    expect(watching(clock, AT_0640)).toBe(false);
  });
});

describe('when an alert fires', () => {
  const [arrive] = planAlerts({ me: meFor(), journeys: [JOURNEY], tasks: [task(uid(1), 'BRC')], now: 0 });
  const [depart] = planAlerts({ me: meFor(), journeys: [JOURNEY], tasks: [task(uid(1), 'BRC', { prev_is_task: true })], now: 0 });
  const far = { latitude: 22.8, longitude: 72.8, accuracy: 10 };
  const near = { latitude: 22.7, longitude: 72.86, accuracy: 10 }; // ~750 m from Nadiad

  it('arrive: inside the radius', () => {
    expect(onFix(arrive, {}, far).fire).toBe(false);
    expect(onFix(arrive, {}, near).fire).toBe(true);
    expect(onFix(arrive, {}, { ...NADIAD, accuracy: 5000 }).fire).toBe(false); // a poor fix decides nothing
  });

  it('depart: only after having been inside', () => {
    expect(onFix(depart, {}, far)).toEqual({ fire: false, mem: {} });
    expect(onFix(depart, {}, near)).toEqual({ fire: false, mem: { seenInside: true } });
    expect(onFix(depart, { seenInside: true }, far).fire).toBe(true);
  });

  it('the timetable fallback waits while GPS works', () => {
    const t0 = arrive.fallbackAt;
    expect(fallbackDue(arrive, null, t0 - 1)).toBe(false);
    expect(fallbackDue(arrive, t0 - 60_000, t0 + 60_000)).toBe(false);
    expect(fallbackDue(arrive, t0 - GPS_STALE_MS - 61_000, t0 + 60_000)).toBe(true);
    expect(fallbackDue(arrive, null, t0)).toBe(true);
    expect(fallbackDue({ ...arrive, latitude: null, longitude: null }, t0, t0)).toBe(true);
    expect(fallbackDue(arrive, null, arrive.watchUntil + 1)).toBe(false);
    expect(fallbackDue({ ...arrive, fallbackAt: null }, null, t0)).toBe(false);
  });
});

describe('on the device', () => {
  const pulled = (extra = {}) => ({
    cursor: '2026-11-04T06:00:00Z', full: false, journeys: [],
    train_activities: [{ train_id: IDS.train, activity_type: 'garbage', enabled: true, remarks_required: false, updated_at: '2026-11-04T00:00:00Z' }],
    train_activity_stations: [],
    journey_station_tasks: [
      { ...task(uid(5101), 'ADI', { seq: 1 }), prev_station_code: null, prev_station_name: null, prev_planned_date: null, prev_planned_arrival: null,
        prev_planned_departure: null, prev_latitude: null, prev_longitude: null },
      task(uid(5102), 'BRC', { seq: 2, prev_planned_arrival: '06:40:00', prev_planned_departure: '06:42:00' }),
    ],
    station_activity_records: [], station_activity_photos: [], ...extra,
  });

  it('v25 adds the previous-halt columns to a v24 database', async () => {
    const db = await createMemoryDb({ migrate: false });
    await migrateTo(db, 24);
    expect((await db.query('PRAGMA table_info(journey_station_tasks)')).map((c) => c.name)).not.toContain('prev_station_code');
    expect(await runMigrations(db)).toMatchObject({ from: 24, applied: [25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42] });
    const cols = (await db.query('PRAGMA table_info(journey_station_tasks)')).map((c) => c.name);
    expect(cols).toEqual(expect.arrayContaining(['prev_station_code', 'prev_planned_date', 'prev_latitude', 'prev_is_task']));
  });

  it('keeps the pulled alert point and offers only stations not yet done', async () => {
    const { store } = await seededStore();
    expect((await store.ingestChanges(pulled())).ok).toBe(true);
    const tasks = await store.stationActivities.alertTasks([IDS.journey]);
    expect(tasks.map((t) => t.station_code)).toEqual(['BRC']); // ADI has no halt before it
    expect(tasks[0]).toMatchObject({ prev_station_code: 'ND', prev_planned_arrival: '06:40', prev_planned_departure: '06:42',
      prev_latitude: NADIAD.latitude, prev_is_task: false });

    // Somebody on the crew records BRC: done, so no alert.
    const record = {
      id: uid(5301), division_id: IDS.division, journey_id: IDS.journey, task_id: uid(5102), activity_type: 'garbage', station_code: 'BRC',
      remarks: null, device_timestamp: '2026-11-04T07:31:00+05:30', server_timestamp: '2026-11-04T02:02:00Z', latitude: 22.31, longitude: 73.18,
      gps_accuracy_m: 9, gps_timestamp: null, location_status: 'ok', station_distance_m: 40, risk_flags: null, created_by_id: IDS.supervisor,
      created_by_name: 'Ravi Kumar', updated_at: '2026-11-04T02:02:00Z',
    };
    expect((await store.ingestChanges(pulled({ journey_station_tasks: [], station_activity_records: [record] }))).ok).toBe(true);
    expect(await store.stationActivities.alertTasks([IDS.journey])).toEqual([]);
  });

  it('computes the alerts of the signed-in user from what is stored', async () => {
    const { store } = await seededStore();
    await store.ingestChanges(pulled());
    const alerts = await computeAlerts(store, meFor(), NOW.getTime());
    expect(alerts.map((a) => [a.stationCode, a.prevCode, a.trigger])).toEqual([['BRC', 'ND', 'arrive']]);
    expect(await computeAlerts(store, meFor(uid(777)), NOW.getTime())).toEqual([]); // not on any journey
    expect(await computeAlerts(store, null, NOW.getTime())).toEqual([]);           // signed out
  });
});

describe('the browser runner', () => {
  function rig() {
    let t = AT_0640 - 30 * 60_000;
    const shown = [];
    const watches = new Map();
    let nextId = 1;
    const geo = {
      watchPosition: (ok) => { watches.set(nextId, ok); return nextId++; },
      clearWatch: (id) => watches.delete(id),
    };
    const store = new Map();
    const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
    let tick = null;
    const runner = createWebAlertRunner({
      geo, notify: (a) => shown.push(a.id), storage, now: () => t,
      setInterval: (fn) => { tick = fn; return 1; }, clearInterval: () => { tick = null; },
    });
    const fix = (p) => [...watches.values()].forEach((ok) => ok({ coords: { ...p, accuracy: 10 } }));
    return { runner, shown, watches, fix, at: (ms) => { t = ms; tick?.(); }, store };
  }
  const alerts = planAlerts({ me: meFor(), journeys: [JOURNEY], tasks: [task(uid(1), 'BRC')], now: 0 });

  it('fires once when GPS reaches the previous halt, then stops watching', () => {
    const r = rig();
    r.runner.sync(alerts);
    expect(r.watches.size).toBe(1);
    r.fix({ latitude: 22.8, longitude: 72.8 });
    expect(r.shown).toEqual([]);
    r.fix({ latitude: 22.7, longitude: 72.86 });
    r.fix({ latitude: 22.7, longitude: 72.86 });
    expect(r.shown).toEqual([alerts[0].id]);
    r.at(AT_0640 - 29 * 60_000);
    expect(r.watches.size).toBe(0);
    r.runner.sync(alerts); // a refresh does not repeat it
    expect(r.shown).toHaveLength(1);
  });

  it('a late train with working GPS gets no early alert; GPS going quiet hands over to the timetable', () => {
    const r = rig();
    r.runner.sync(alerts);
    r.at(AT_0640 - 60_000);
    r.fix({ latitude: 22.8, longitude: 72.8 }); // still far away at 06:39
    r.at(AT_0640 + 5 * 60_000);
    expect(r.shown).toEqual([]);                // planned time passed, GPS says not there yet
    r.at(AT_0640 + 5 * 60_000 + GPS_STALE_MS);  // no fix since: GPS is quiet
    expect(r.shown).toEqual([alerts[0].id]);
  });

  it('an empty plan (signed out) stops GPS and the timer', () => {
    const r = rig();
    r.runner.sync(alerts);
    r.runner.sync([]);
    expect(r.watches.size).toBe(0);
    expect(r.runner.state.alerts).toEqual([]);
  });
});
