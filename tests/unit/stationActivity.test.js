// Station activities (garbage collection, carriage watering) on the device: capture through the local-first
// path, the rules it shares with the server, ingesting the pull without losing what is not yet delivered,
// derived Done, cleanup, the offline report and the one-time full pull after the upgrade.
import { describe, expect, it } from 'vitest';
import { createMemoryDb } from '../helpers/memoryDb.js';
import { createMemoryFiles } from '../helpers/memoryFiles.js';
import { MIGRATIONS, runMigrations } from '../../src/database/migrations.js';
import { createLocalStore } from '../../src/services/localStore.js';
import { createLocalApi } from '../../src/services/localApi.js';
import { createLocalFirstApi } from '../../src/services/localFirstApi.js';
import { createOperationsQueue } from '../../src/services/operationsQueue.js';
import { ApiError } from '../../src/services/apiClient.js';
import { stationActivityAccess } from '../../src/services/authorization.js';
import { PAYLOAD_FIELDS, groupByDirection } from '../../src/database/stationActivityRepository.js';
import { blockingStations } from '../../src/pages/ops/StationActivity.jsx';
import { FIELD_PERMS, GPS, IDS, NOW, PHOTO, TS, actorFor, seededStore, uid } from '../helpers/operationalFixtures.js';

const T = '2026-11-04T06:00:00Z';
const TASK = { adi: uid(5101), brc: uid(5102), brcBack: uid(5103), nd: uid(5104), bct: uid(5105) };
const PERMS = [...FIELD_PERMS, 'garbage.submit', 'garbage.read', 'watering.submit', 'watering.read'];
const actor = (id = IDS.janitor1, perms = PERMS, extra = {}) => ({ ...actorFor(id, perms), ...extra });

const task = (id, code, extra = {}) => ({
  id, journey_id: IDS.journey, activity_type: 'garbage', direction: 1, train_id: IDS.train, train_no: '12951', station_code: code,
  station_name: `${code} Jn`, seq: 1, planned_date: '2026-11-04', planned_arrival: '07:30', planned_departure: '07:35', is_active: true,
  updated_at: T, ...extra,
});

// What GET /sync/changes sends for the fixture journey (backend services/station_activities.changes_for_device).
function stationChanges(extra = {}) {
  return {
    cursor: '2026-11-04T06:00:00Z', full: false, journeys: [],
    train_activities: [
      { train_id: IDS.train, activity_type: 'garbage', enabled: true, remarks_required: false, updated_at: T },
      { train_id: IDS.linkedTrain, activity_type: 'garbage', enabled: true, remarks_required: true, updated_at: T },
      { train_id: IDS.train, activity_type: 'watering', enabled: true, remarks_required: false, updated_at: T },
      { train_id: uid(999), activity_type: 'garbage', enabled: true, remarks_required: false, updated_at: T }, // not on this device
    ],
    train_activity_stations: [
      { id: uid(5201), train_id: IDS.train, activity_type: 'garbage', station_code: 'ADI', seq: 1, is_active: true, updated_at: T },
      { id: uid(5202), train_id: IDS.train, activity_type: 'garbage', station_code: 'BRC', seq: 3, is_active: true, updated_at: T },
    ],
    journey_station_tasks: [
      task(TASK.adi, 'ADI', { seq: 1 }), task(TASK.brc, 'BRC', { seq: 2 }),
      task(TASK.brcBack, 'BRC', { seq: 3, direction: 2, train_id: IDS.linkedTrain, train_no: '12952', planned_date: '2026-11-05' }),
      task(TASK.bct, 'BCT', { seq: 4, is_active: false }),
      task(TASK.nd, 'ND', { activity_type: 'watering', seq: 1 }),
      task(uid(5199), 'XYZ', { journey_id: uid(998) }), // a journey this device does not hold
    ],
    station_activity_records: [],
    station_activity_photos: [],
    ...extra,
  };
}

async function stationStore(opts = {}) {
  const ctx = await seededStore(opts);
  const result = await ctx.store.ingestChanges(stationChanges());
  expect(result.ok).toBe(true);
  return ctx;
}

function capture(extra = {}, { photos = 1, by = actor() } = {}) {
  const ids = Array.from({ length: photos }, () => crypto.randomUUID());
  const payload = {
    id: crypto.randomUUID(), journey_id: IDS.journey, task_id: TASK.brc, activity_type: 'garbage', remarks: 'Bins emptied',
    device_timestamp: TS, ...GPS, location_status: 'ok', photo_media_ids: ids, ...extra,
  };
  const kind = `${payload.activity_type}_photo`;
  return { type: 'station_activity.create', payload, media: (payload.photo_media_ids ?? []).map((id) => ({ id, kind, dataUrl: PHOTO })), actor: by };
}

const count = async (db, table, where = '1 = 1', params = []) => (await db.query(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`, params))[0].n;

const serverRecord = (id, extra = {}) => ({
  id, division_id: IDS.division, journey_id: IDS.journey, task_id: TASK.brc, activity_type: 'garbage', station_code: 'BRC',
  remarks: 'From the server', device_timestamp: '2026-11-04T10:00:00+05:30', server_timestamp: '2026-11-04T04:31:00Z',
  latitude: 22.31, longitude: 73.18, gps_accuracy_m: 9, gps_timestamp: null, location_status: 'ok', station_distance_m: 40,
  risk_flags: null, created_by_id: IDS.supervisor, created_by_name: 'Ravi Kumar', updated_at: T, ...extra,
});

describe('station activity capture', () => {
  it('saves the record, its photos, the outbox entry and an audit event together', async () => {
    const { db, store, files } = await stationStore();
    const c = capture({}, { photos: 3 });
    await store.capture(c);
    const [row] = await db.query('SELECT * FROM station_activity_records WHERE id = ?', [c.payload.id]);
    expect(row).toMatchObject({
      task_id: TASK.brc, station_code: 'BRC', division_id: IDS.division, created_by_id: IDS.janitor1, sync_status: 'pending',
      origin: 'local', location_status: 'ok', captured_on: '2026-11-04',
    });
    expect((await db.query('SELECT media_id, position FROM station_activity_photos WHERE record_id = ? ORDER BY position', [c.payload.id])))
      .toEqual(c.payload.photo_media_ids.map((media_id, i) => ({ media_id, position: i + 1 })));
    expect(await count(db, 'media_files', "kind = 'garbage_photo' AND owner_table = 'station_activity_records'")).toBe(3);
    expect(files.map.size).toBe(3);
    const [entry] = await db.query("SELECT * FROM sync_outbox WHERE entity_id = ? AND sync_status = 'pending'", [c.payload.id]);
    const { op, media } = JSON.parse(entry.payload);
    expect(entry.operation).toBe('station_activity.create');
    expect(Object.keys(op.payload).every((k) => PAYLOAD_FIELDS.has(k))).toBe(true);
    expect(op.payload).not.toHaveProperty('created_by_id');
    expect(op.payload).not.toHaveProperty('division_id');
    expect(media.map((m) => m.kind)).toEqual(['garbage_photo', 'garbage_photo', 'garbage_photo']);
    expect(await count(db, 'audit_events', "action = 'station_activity.create.local' AND entity_id = ?", [c.payload.id])).toBe(1);
  });

  it('writes nothing at all when any part fails, and leaves no photo file behind', async () => {
    const { db, store, files } = await stationStore();
    const first = capture();
    await store.capture(first);
    const before = { records: await count(db, 'station_activity_records'), photos: await count(db, 'station_activity_photos'),
      media: await count(db, 'media_files'), outbox: await count(db, 'sync_outbox'), files: files.map.size };
    // Same record id again (an app killed and re-run must not save it twice): the record insert fails last.
    const again = capture({ id: first.payload.id }, { photos: 2 });
    await expect(store.capture(again)).rejects.toThrow();
    expect({ records: await count(db, 'station_activity_records'), photos: await count(db, 'station_activity_photos'),
      media: await count(db, 'media_files'), outbox: await count(db, 'sync_outbox'), files: files.map.size }).toEqual(before);
    // Storage full while the photos are written: nothing is saved either.
    const full = createMemoryFiles();
    full.write = async () => { throw Object.assign(new Error('QuotaExceededError'), { name: 'QuotaExceededError' }); };
    const tight = createLocalStore({ db, files: full, now: () => NOW, logger: null });
    await expect(tight.capture(capture())).rejects.toMatchObject({ code: expect.any(String) });
    expect(await count(db, 'station_activity_records')).toBe(before.records);
  });

  it('applies the server rules on the device', async () => {
    const { store } = await stationStore();
    const refused = async (c, code) => expect(store.capture(c)).rejects.toMatchObject({ code });
    await refused(capture({}, { by: actor(IDS.janitor1, FIELD_PERMS) }), 'permission_denied');
    await refused(capture({}, { by: actor(IDS.janitor1, PERMS, { modules: ['attendance', 'watering'] }) }), 'module_disabled');
    await refused(capture({}, { by: actor(IDS.outsider) }), 'not_journey_staff');
    await refused(capture({ task_id: TASK.nd }), 'task_activity_mismatch');
    await refused(capture({ task_id: crypto.randomUUID() }), 'task_not_found');
    await refused(capture({ remarks: null, task_id: TASK.brcBack }), 'remarks_required'); // the return train asks for remarks
    await refused(capture({ remarks: 'x'.repeat(501) }), 'invalid_value');
    await refused(capture({}, { photos: 0 }), 'photos_required');
    await refused(capture({}, { photos: 6 }), 'photos_required');
    await refused(capture({ created_by_id: IDS.supervisor }), 'invalid_value');
    await refused(capture({ station_code: 'BCT' }), 'invalid_value');
    await refused(capture({ location_status: 'denied' }), 'invalid_value'); // coordinates without a fix
    await refused(capture({ location_status: 'ok', latitude: null, longitude: null }), 'gps_required');
    await refused(capture({ device_timestamp: '2026-11-03T11:00:00+05:30' }), 'outside_journey');
    await refused(capture({ journey_id: IDS.cancelledJourney }), 'journey_cancelled');
    await refused(capture({ device_timestamp: '2026-11-04T13:00:00+05:30' }), 'clock_skew'); // over 10 minutes ahead
    await refused(capture({ activity_type: 'sweeping' }), 'permission_denied'); // no such right; refused before validation
  });

  it('closes a journey for late records after the division grace, as the server does', async () => {
    const later = new Date(Date.parse('2026-11-07T06:00:00Z'));
    const { store } = await stationStore({ now: () => later });
    await expect(store.capture(capture())).rejects.toMatchObject({ code: 'journey_closed' });
  });

  it('accepts denied or missing location, and a station Train Master has since dropped', async () => {
    const { db, store } = await stationStore();
    await store.capture(capture({ latitude: null, longitude: null, gps_accuracy_m: null, location_status: 'denied' }));
    await store.capture(capture({ latitude: null, longitude: null, gps_accuracy_m: null, location_status: 'unavailable', task_id: TASK.adi }));
    await store.capture(capture({ task_id: TASK.bct })); // inactive, but the task exists
    expect((await db.query('SELECT location_status FROM station_activity_records ORDER BY location_status')).map((r) => r.location_status))
      .toEqual(['denied', 'ok', 'unavailable']);
  });

  it('keeps garbage and watering apart', async () => {
    const { store } = await stationStore();
    await store.capture(capture({ task_id: TASK.nd, activity_type: 'watering' }));
    expect((await store.stationActivities.journeyActivity(IDS.journey, 'watering')).done).toBe(1);
    expect((await store.stationActivities.journeyActivity(IDS.journey, 'garbage')).done).toBe(0);
    const c = capture();
    c.media = c.media.map((m) => ({ ...m, kind: 'watering_photo' }));
    await store.capture(c); // the photo is staged under the kind given; the server refuses the mismatch (media_mismatch)
    expect(stationActivityAccess({ user: { id: IDS.janitor1 }, divisions: { [IDS.division]: PERMS }, client: { modules: ['garbage'] } },
      'watering', { division_id: IDS.division, supervisor_id: IDS.supervisor, staff: [] })).toEqual({ view: false, capture: false });
  });
});

describe('place name and station order', () => {
  it('saves the place name of the location with the record', async () => {
    const { db, store } = await stationStore();
    const c = capture({ location_name: 'Platform 2, Vadodara Jn' });
    await store.capture(c);
    expect((await db.query('SELECT location_name FROM station_activity_records WHERE id = ?', [c.payload.id]))[0].location_name).toBe('Platform 2, Vadodara Jn');
    expect((await store.stationActivities.get(c.payload.id)).location_name).toBe('Platform 2, Vadodara Jn');
  });

  it('opens a station only when every station before it is done; emergency ones never wait', () => {
    const t = (id, seq, extra = {}) => ({ id, seq, direction: 1, train_no: '1', is_active: true, is_emergency: false, status: 'pending', station_code: id, ...extra });
    const tasks = [t('S3', 1), t('S5', 2), t('S8', 3), t('R2', 1, { direction: 2 }), t('E', 4, { is_emergency: true })];
    expect([...blockingStations(tasks)].map(([id, b]) => [id, b.id])).toEqual([['S5', 'S3'], ['S8', 'S3'], ['R2', 'S3']]);
    tasks[0].status = 'done';
    expect([...blockingStations(tasks)].map(([id, b]) => [id, b.id])).toEqual([['S8', 'S5'], ['R2', 'S5']]);
    expect(blockingStations(tasks.map((x) => ({ ...x, status: 'done' }))).size).toBe(0);
  });
});

describe('emergency stations', () => {
  const me = { userId: IDS.janitor1, permissions: { [IDS.division]: PERMS } };
  const ROUTE = [{ code: 'ADI', name: 'Ahmedabad Jn' }, { code: 'ND', name: 'Nadiad Jn' }, { code: 'BRC', name: 'Vadodara Jn' }];

  async function withRoute() {
    const ctx = await stationStore();
    await ctx.db.run('UPDATE trains SET route_stations = ? WHERE id IN (?, ?)', [JSON.stringify(ROUTE), IDS.train, IDS.linkedTrain]);
    return ctx;
  }

  it('adds a station of the route with its first record, and sends it for the server to add', async () => {
    const { db, store } = await withRoute();
    const newTask = crypto.randomUUID();
    const c = capture({ task_id: newTask, activity_type: 'watering', emergency_station: { station_code: 'BRC', direction: 1 } });
    await store.capture(c);
    const [t] = await db.query('SELECT * FROM journey_station_tasks WHERE id = ?', [newTask]);
    expect(t).toMatchObject({ station_code: 'BRC', station_name: 'Vadodara Jn', direction: 1, is_emergency: 1, sync_status: 'pending', seq: 2, train_no: '12951' });
    const [entry] = await db.query("SELECT * FROM sync_outbox WHERE entity_id = ? AND sync_status = 'pending'", [c.payload.id]);
    expect(JSON.parse(entry.payload).op.payload.emergency_station).toEqual({ station_code: 'BRC', direction: 1 });

    const local = createLocalApi({ store, getContext: () => me });
    const list = await local.get(`/journeys/${IDS.journey}/activities/watering`);
    expect(list.tasks.map((x) => [x.station_code, x.is_emergency, x.status])).toEqual([['ND', false, 'pending'], ['BRC', true, 'done']]);
    expect(list.route[1].map((h) => h.code)).toEqual(['ADI', 'ND', 'BRC']);
    expect(list.route[2].map((h) => h.code)).toEqual(['ADI', 'ND', 'BRC']);

    // Online before it synced: the server does not know the station yet, the device adds it to the answer.
    const server = { ...list, done: 0, total: 1, tasks: list.tasks.filter((x) => !x.is_emergency).map((x) => ({ ...x, records: [] })) };
    const api = createLocalFirstApi({ remote: { get: async () => server }, local, store, isOnline: () => true, getContext: () => me, logger: null });
    const { data } = await api.getWithSource(`/journeys/${IDS.journey}/activities/watering`);
    expect(data.tasks.map((x) => [x.station_code, x.status])).toEqual([['ND', 'pending'], ['BRC', 'done']]);
    expect([data.done, data.total]).toEqual([1, 2]);

    // The server sends it back: the same row, now synced.
    await store.ingestChanges(stationChanges({ journey_station_tasks: [task(newTask, 'BRC', { activity_type: 'watering', seq: 2, is_emergency: true })] }));
    expect((await db.query('SELECT sync_status, is_emergency FROM journey_station_tasks WHERE id = ?', [newTask]))[0]).toEqual({ sync_status: 'synced', is_emergency: 1 });
  });

  it('uses the listed task for a station already on the list, and refuses one off the route', async () => {
    const { db, store } = await withRoute();
    const listed = capture({ task_id: crypto.randomUUID(), emergency_station: { station_code: 'BRC', direction: 1 } });
    await store.capture(listed);
    expect((await db.query('SELECT task_id FROM station_activity_records WHERE id = ?', [listed.payload.id]))[0].task_id).toBe(TASK.brc);
    const before = await count(db, 'journey_station_tasks');
    await expect(store.capture(capture({ task_id: crypto.randomUUID(), emergency_station: { station_code: 'NDLS', direction: 1 } })))
      .rejects.toMatchObject({ code: 'station_not_on_route' });
    await expect(store.capture(capture({ task_id: crypto.randomUUID(), emergency_station: { station_code: 'ND', direction: 3 } })))
      .rejects.toMatchObject({ code: 'invalid_value' });
    expect(await count(db, 'journey_station_tasks')).toBe(before);
  });
});

describe('station activity pull', () => {
  it('stores configuration and tasks, skipping rows of trains and journeys this device does not hold', async () => {
    const { db, store } = await stationStore();
    expect(await count(db, 'train_activities')).toBe(3);
    expect(await count(db, 'journey_station_tasks')).toBe(5);
    expect((await store.masters.getTrainActivities(IDS.linkedTrain)).garbage).toMatchObject({ enabled: true, remarks_required: true });
    // Ingesting the same pull again changes nothing (a full pull over what is here is safe).
    expect((await store.ingestChanges(stationChanges())).ok).toBe(true);
    expect(await count(db, 'journey_station_tasks')).toBe(5);
  });

  it('never overwrites a record this device has not delivered; synced ones take the server findings', async () => {
    const { db, store } = await stationStore();
    const mine = capture();
    await store.capture(mine);
    const theirs = uid(5301);
    await store.ingestChanges(stationChanges({
      station_activity_records: [serverRecord(mine.payload.id, { remarks: 'Changed elsewhere', risk_flags: ['far_from_station'] }), serverRecord(theirs)],
      station_activity_photos: [{ record_id: theirs, media_id: uid(5401), position: 1 }, { record_id: mine.payload.id, media_id: uid(5402), position: 1 }],
    }));
    const [local] = await db.query('SELECT * FROM station_activity_records WHERE id = ?', [mine.payload.id]);
    expect(local).toMatchObject({ remarks: 'Bins emptied', sync_status: 'pending', risk_flags: null, origin: 'local' });
    expect((await db.query('SELECT media_id FROM station_activity_photos WHERE record_id = ?', [mine.payload.id])).map((r) => r.media_id))
      .toEqual(mine.payload.photo_media_ids);
    const [crew] = await db.query('SELECT * FROM station_activity_records WHERE id = ?', [theirs]);
    expect(crew).toMatchObject({ origin: 'server', sync_status: 'synced', created_by_id: IDS.supervisor });
    // Once synced, a later pull may update what the server found (but never the captured facts).
    await store.ingestChanges(stationChanges({ station_activity_records: [serverRecord(theirs, { risk_flags: ['far_from_station'], remarks: 'edited' })] }));
    const [after] = await db.query('SELECT remarks, risk_flags FROM station_activity_records WHERE id = ?', [theirs]);
    expect(after).toEqual({ remarks: 'From the server', risk_flags: '["far_from_station"]' });
  });
});

describe('derived Done', () => {
  it('counts a station done when any live record exists, anyone\'s, and groups by direction', async () => {
    const { db, store } = await stationStore();
    let g = await store.stationActivities.journeyActivity(IDS.journey, 'garbage');
    expect([g.done, g.total]).toEqual([0, 3]); // BCT is inactive and unrecorded: not shown
    expect(g.tasks.map((t) => [t.direction, t.station_code, t.status])).toEqual([[1, 'ADI', 'pending'], [1, 'BRC', 'pending'], [2, 'BRC', 'pending']]);
    expect(g.remarks_required).toEqual({ 1: false, 2: true });
    await store.ingestChanges(stationChanges({ station_activity_records: [serverRecord(uid(5301))] })); // a crew mate's
    const rejected = capture({ task_id: TASK.adi });
    await store.capture(rejected);
    await db.run("UPDATE station_activity_records SET sync_status = 'rejected' WHERE id = ?", [rejected.payload.id]);
    await store.capture(capture({ task_id: TASK.bct })); // pending, on the dropped station
    g = await store.stationActivities.journeyActivity(IDS.journey, 'garbage');
    expect(g.tasks.map((t) => [t.station_code, t.status, t.is_active])).toEqual([
      ['ADI', 'pending', true], ['BRC', 'done', true], ['BRC', 'pending', true], ['BCT', 'done', false]]);
    expect([g.done, g.total]).toEqual([2, 4]);
    expect(groupByDirection(g.tasks).map((x) => [x.direction, x.tasks.length])).toEqual([[1, 3], [2, 1]]);
    expect(await store.stationActivities.counts(IDS.journey)).toEqual({ garbage: { done: 2, total: 4 }, watering: { done: 0, total: 1 } });
    expect(await count(db, 'journey_station_tasks', "id = ? AND is_active = 0", [TASK.bct])).toBe(1); // nothing stored as done
  });
});

describe('station activity reads', () => {
  const me = { userId: IDS.janitor1, permissions: { [IDS.division]: PERMS } };

  it('answers the journey route offline and overlays pending records on a server answer', async () => {
    const { store } = await stationStore();
    const local = createLocalApi({ store, getContext: () => me });
    const c = capture();
    await store.capture(c);
    const offline = await local.get(`/journeys/${IDS.journey}/activities/garbage`);
    expect(offline.done).toBe(1);
    const noRight = createLocalApi({ store, getContext: () => ({ userId: IDS.janitor1, permissions: { [IDS.division]: FIELD_PERMS } }) });
    await expect(noRight.get(`/journeys/${IDS.journey}/activities/garbage`)).rejects.toMatchObject({ status: 403 });
    const server = { journey_id: IDS.journey, activity_type: 'garbage', done: 0, total: 3, remarks_required: { 1: false },
      tasks: offline.tasks.map((t) => ({ ...t, status: 'pending', records: [] })) };
    const remote = { get: async () => server };
    const api = createLocalFirstApi({ remote, local, store, isOnline: () => true, getContext: () => me, logger: null });
    const { data, source } = await api.getWithSource(`/journeys/${IDS.journey}/activities/garbage`);
    expect(source).toBe('remote');
    expect(data.done).toBe(1);
    expect(data.tasks.find((t) => t.id === TASK.brc).records.map((r) => r.sync_status)).toEqual(['pending']);
    const offlineApi = createLocalFirstApi({ remote: { get: async () => { throw new ApiError(0, 'network_error', 'offline'); } }, local, store,
      isOnline: () => true, getContext: () => me, logger: null });
    expect((await offlineApi.getWithSource(`/journeys/${IDS.journey}/activities/garbage`)).source).toBe('local');
  });

  it('keeps a server answer for offline reading, crew records included', async () => {
    const { db, store } = await stationStore();
    const answer = await store.stationActivities.journeyActivity(IDS.journey, 'garbage');
    const rec = { ...serverRecord(uid(5302)), photo_media_ids: [uid(5403), uid(5404)] };
    answer.tasks[1].records = [rec];
    await store.ingestResponse('GET', `/journeys/${IDS.journey}/activities/garbage`, answer);
    expect((await db.query('SELECT media_id FROM station_activity_photos WHERE record_id = ? ORDER BY position', [rec.id])).map((r) => r.media_id))
      .toEqual(rec.photo_media_ids);
  });

  it('builds the station-wise report from the device', async () => {
    const { store } = await stationStore();
    await store.ingestChanges(stationChanges({ station_activity_records: [serverRecord(uid(5301), { risk_flags: ['far_from_station'] })],
      station_activity_photos: [{ record_id: uid(5301), media_id: uid(5401), position: 1 }] }));
    await store.capture(capture({ latitude: null, longitude: null, gps_accuracy_m: null, location_status: 'denied' }, { photos: 2 }));
    const reader = [...PERMS, 'reports.read', 'reports.station_activities'];
    const local = createLocalApi({ store, getContext: () => ({ userId: IDS.janitor1, permissions: { [IDS.division]: reader } }) });
    const report = await local.get('/reports/station-activities', { activity_type: 'garbage' });
    expect(report.total).toBe(3);
    const brc = report.items.find((r) => r.task_id === TASK.brc);
    expect(brc).toMatchObject({ status: 'done', record_count: 2, photo_count: 3, location_flagged: true, far_from_station: true, pending_sync: true });
    expect(brc.captured_by).toEqual(['Ravi Kumar', 'Sunita Devi']);
    expect((await local.get('/reports/station-activities', { activity_type: 'garbage', status: 'pending' })).total).toBe(2);
    expect((await local.get('/reports/station-activities', { activity_type: 'garbage', page_size: 1, page: 2 })).items).toHaveLength(1);
    // Another user of the same device does not see this user's unsynced record.
    const other = createLocalApi({ store, getContext: () => ({ userId: IDS.janitor2, permissions: { [IDS.division]: reader } }) });
    expect((await other.get('/reports/station-activities', { activity_type: 'garbage' })).items.find((r) => r.task_id === TASK.brc).record_count).toBe(1);
    const noRead = createLocalApi({ store, getContext: () => ({ userId: IDS.janitor1, permissions: { [IDS.division]: [...FIELD_PERMS, 'reports.station_activities'] } }) });
    await expect(noRead.get('/reports/station-activities', { activity_type: 'garbage' })).rejects.toMatchObject({ status: 403 });
    const notGiven = createLocalApi({ store, getContext: () => ({ userId: IDS.janitor1, permissions: { [IDS.division]: PERMS } }) });
    await expect(notGiven.get('/reports/station-activities', { activity_type: 'garbage' })).rejects.toMatchObject({ status: 403 });
  });
});

describe('station activity sync', () => {
  function fakeApi() {
    const media = new Map();
    const calls = [];
    return {
      calls, media,
      async get(path) {
        calls.push(['GET', path]);
        const m = media.get(path.split('/')[2]);
        if (!m) throw new ApiError(404, 'not_found', 'Media not found');
        return m;
      },
      async post(path, body) {
        calls.push(['POST', path, body]);
        if (path === '/media') { media.set(body.id, { ...body, status: 'pending' }); return media.get(body.id); }
        return { results: body.operations.map((o) => ({ op_id: o.op_id, type: o.type, outcome: 'acknowledged', http_status: 201, server_timestamp: '2026-11-04T06:00:05Z' })) };
      },
      async putRaw(path) { calls.push(['PUT', path]); media.get(path.split('/')[2]).status = 'uploaded'; return {}; },
    };
  }

  it('uploads every photo before the record, then marks it synced', async () => {
    const { db, store } = await stationStore();
    const api = fakeApi();
    const queue = createOperationsQueue({ db, store, getApi: async () => api, isOnline: () => true, getActor: () => ({ actor: actor() }) });
    const c = capture({}, { photos: 2 });
    const outcome = await queue.submit({ type: c.type, payload: c.payload, media: c.media });
    expect(outcome.status).toBe('synced');
    const order = api.calls.filter(([m, p]) => m !== 'GET' || p === '/sync/batch').map(([m, p]) => `${m} ${p.split('/').slice(0, 2).join('/')}`);
    expect(order).toEqual(['POST /media', 'PUT /media', 'POST /media', 'PUT /media', 'POST /sync']);
    const batch = api.calls.find(([, p]) => p === '/sync/batch')[2];
    expect(batch.operations[0]).toMatchObject({ type: 'station_activity.create', payload: { id: c.payload.id, photo_media_ids: c.payload.photo_media_ids } });
    expect((await db.query('SELECT sync_status FROM station_activity_records WHERE id = ?', [c.payload.id]))[0].sync_status).toBe('synced');
    expect([...api.media.values()].every((m) => m.kind === 'garbage_photo' && m.journey_id === IDS.journey)).toBe(true);
  });
});

describe('cleanup and upgrade', () => {
  it('clears synced station records a day after their journey ends, never pending ones', async () => {
    const later = new Date(Date.parse('2026-11-07T06:00:00Z'));
    const { db, store } = await stationStore();
    const pending = capture({ task_id: TASK.adi });
    await store.capture(pending);
    await store.ingestChanges(stationChanges({ station_activity_records: [serverRecord(uid(5301))],
      station_activity_photos: [{ record_id: uid(5301), media_id: uid(5401), position: 1 }] }));
    const afterwards = createLocalStore({ db, files: createMemoryFiles(), now: () => later, logger: null });
    await afterwards.cleanup({ force: true });
    expect((await db.query('SELECT id FROM station_activity_records')).map((r) => r.id)).toEqual([pending.payload.id]);
    expect(await count(db, 'station_activity_photos', 'record_id = ?', [uid(5301)])).toBe(0);
    expect(await count(db, 'sync_outbox', "entity_id = ? AND sync_status = 'pending'", [pending.payload.id])).toBe(1);
  });

  it('clears the pull cursor once on upgrade, keeping every queued operation and record', async () => {
    const db = await createMemoryDb({ migrate: false });
    for (const m of MIGRATIONS.filter((x) => x.version <= 22)) {
      const statements = m.prepare ? await m.prepare(db) : m.statements;
      await db.transaction([...statements.map((s) => (typeof s === 'string' ? { sql: s } : s)), { sql: `PRAGMA user_version = ${m.version}` }]);
    }
    const store = createLocalStore({ db, files: createMemoryFiles(), now: () => NOW, logger: null });
    // A device on the old version: a cursor, an attendance waiting to go up.
    await db.transaction([store.syncState.checkpointStatement('changes', { cursor: '2026-11-01T00:00:00Z', now: T })]);
    await db.run(`INSERT INTO sync_outbox (id, entity_type, entity_id, operation, payload, sync_status, created_at, updated_at)
      VALUES ('op-1', 'operation', 'rec-1', 'attendance.create', '{"op":{}}', 'pending', ?, ?)`, [T, T]);
    expect(await runMigrations(db)).toMatchObject({ from: 22, applied: [23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42] });
    const [cp] = await db.query("SELECT * FROM sync_checkpoints WHERE scope = 'changes'");
    expect(cp).toMatchObject({ cursor: null, last_success_at: T });
    expect(await db.query("SELECT id, sync_status FROM sync_outbox")).toEqual([{ id: 'op-1', sync_status: 'pending' }]);
    // The next pull is a full one; its new cursor is kept, and migrations do not clear it again.
    await db.transaction([store.syncState.checkpointStatement('changes', { cursor: '2026-11-04T06:00:00Z', now: T })]);
    expect(await runMigrations(db)).toMatchObject({ applied: [] });
    expect((await store.syncState.getCheckpoint('changes')).cursor).toBe('2026-11-04T06:00:00Z');
  });

  it('starts a fresh install with no cursor to clear', async () => {
    const db = await createMemoryDb();
    expect(await db.query('SELECT * FROM sync_checkpoints')).toEqual([]);
  });
});

describe('capture helpers', () => {
  it('takes one location fix at the shutter and never rejects or hangs', async () => {
    const { locateOnce } = await import('../../src/utils/capture.js');
    const geo = (fn) => ({ getCurrentPosition: fn });
    expect(await locateOnce({ geo: geo((ok) => ok({ coords: { latitude: 22.31, longitude: 73.18, accuracy: 9 }, timestamp: Date.now() })) }))
      .toMatchObject({ location_status: 'ok', latitude: 22.31, longitude: 73.18, gps_accuracy_m: 9, gps_timestamp: expect.any(String) });
    expect(await locateOnce({ geo: geo((ok, fail) => fail({ code: 1 })) })).toEqual({ location_status: 'denied' });
    expect(await locateOnce({ geo: geo((ok, fail) => fail({ code: 3 })) })).toEqual({ location_status: 'unavailable' });
    expect(await locateOnce({ geo: null })).toEqual({ location_status: 'unavailable' });
    expect(await locateOnce({ geo: geo(() => {}), timeout: 10 })).toEqual({ location_status: 'unavailable' }); // no answer at all
  });

  it('decides who sees a station activity and who may capture it', () => {
    const journey = { division_id: IDS.division, supervisor_id: IDS.supervisor, staff: [{ user_id: IDS.janitor1, removed_at: null }] };
    const me = (id, perms, modules = null) => ({ user: { id }, divisions: { [IDS.division]: perms }, client: modules ? { modules } : null });
    expect(stationActivityAccess(me(IDS.janitor1, PERMS), 'garbage', journey)).toEqual({ view: true, capture: true });
    expect(stationActivityAccess(me(IDS.outsider, PERMS), 'garbage', journey)).toEqual({ view: true, capture: false });
    expect(stationActivityAccess(me(IDS.janitor1, ['garbage.read']), 'garbage', journey)).toEqual({ view: true, capture: false });
    expect(stationActivityAccess(me(IDS.janitor1, FIELD_PERMS), 'garbage', journey)).toEqual({ view: false, capture: false });
    expect(stationActivityAccess(me(IDS.janitor1, PERMS, ['garbage']), 'watering', journey)).toEqual({ view: false, capture: false });
  });
});
