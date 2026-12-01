// Station activities: garbage collection and carriage watering at a journey's stations (backend 0032;
// services/station_activities.py). Both work the same way and differ only by activity_type.
//
// journey_station_tasks: the journey's stations per activity, pulled from the server (it makes them from both
//   trains' Train Master configuration). A station Train Master dropped stays, inactive; a record captured
//   against it is still accepted, here as on the server.
// station_activity_records / _photos: captured here ('station_activity.create', saved first, then synced), or
//   pulled for the rest of the crew (their photos stay on the server and load on demand when online).
//
// Done is derived, never stored: a task is done when a live record (pending here or synced, anyone's) exists.
//
// Emergency stations (backend 0035): the crew may add any station of the journey's route to the list, e.g. the
// water ran out before the next watering station. The task is made here with the first record (same id the
// server will use; sync_status 'pending' until the server sends it back) and the record carries
// `emergency_station` {station_code, direction} so the server creates it too.
import { addDays, istDate } from '../utils/businessDate.js';
import { LocalRuleError } from './errors.js';
import { optionalText, requireDeviceTimestamp, requireCaptureWindow, requireGps, requireUuid, UUID_RE } from './captureRules.js';
import { bool, fromBool, insertStatement, parseJson, placeholders, upsertStatement } from './sqlHelpers.js';

export const ACTIVITY_TYPES = ['garbage', 'watering'];
export const ACTIVITY_LABELS = { garbage: 'Garbage collection', watering: 'Carriage watering' };
export const PHOTO_KIND = { garbage: 'garbage_photo', watering: 'watering_photo' };
// Backend app/models/station_activities.py MIN_PHOTOS / MAX_PHOTOS / REMARKS_MAX.
export const MIN_PHOTOS = 1;
export const MAX_PHOTOS = 5;
export const REMARKS_MAX = 500;
export const LOCATION_STATUSES = ['ok', 'denied', 'unavailable'];
const LIVE = "sync_status NOT IN ('rejected', 'conflict')";

// Exactly what the server's StationActivityIn accepts. Anything else (created_by_id, division_id,
// server_timestamp, risk_flags, status, station_code, device_id) is the server's to set, and the server
// rejects a payload that carries it, so the device refuses it before anything is saved.
export const PAYLOAD_FIELDS = new Set(['id', 'journey_id', 'task_id', 'activity_type', 'remarks', 'device_timestamp', 'latitude',
  'longitude', 'gps_accuracy_m', 'gps_timestamp', 'location_status', 'location_name', 'photo_media_ids', 'emergency_station']);

export const requireActivity = (v) => {
  if (!ACTIVITY_TYPES.includes(v)) throw new LocalRuleError('invalid_value', 'activity_type must be garbage or watering.');
  return v;
};

const recordOut = (r, photos = [], names = {}) => ({
  id: r.id, division_id: r.division_id, journey_id: r.journey_id, task_id: r.task_id, activity_type: r.activity_type,
  station_code: r.station_code, remarks: r.remarks, device_timestamp: r.device_timestamp, server_timestamp: r.server_timestamp,
  latitude: r.latitude, longitude: r.longitude, gps_accuracy_m: r.gps_accuracy_m, gps_timestamp: r.gps_timestamp,
  location_status: r.location_status, location_name: r.location_name ?? null, station_distance_m: r.station_distance_m, risk_flags: parseJson(r.risk_flags),
  created_by_id: r.created_by_id, created_by_name: names[r.created_by_id] ?? null,
  photo_media_ids: photos.filter((p) => p.record_id === r.id).sort((a, b) => a.position - b.position).map((p) => p.media_id),
  origin: r.origin, sync_status: r.sync_status, last_sync_error: r.last_sync_error, updated_at: r.updated_at,
});

const taskOut = (t) => ({
  id: t.id, journey_id: t.journey_id, activity_type: t.activity_type, direction: t.direction, train_id: t.train_id,
  train_no: t.train_no, station_code: t.station_code, station_name: t.station_name, seq: t.seq, planned_date: t.planned_date,
  planned_arrival: t.planned_arrival, planned_departure: t.planned_departure, is_active: fromBool(t.is_active),
  is_emergency: fromBool(t.is_emergency ?? 0), updated_at: t.server_updated_at ?? t.updated_at,
  prev_station_code: t.prev_station_code ?? null, prev_station_name: t.prev_station_name ?? null,
  prev_planned_date: t.prev_planned_date ?? null, prev_planned_arrival: t.prev_planned_arrival ?? null,
  prev_planned_departure: t.prev_planned_departure ?? null, prev_latitude: t.prev_latitude ?? null,
  prev_longitude: t.prev_longitude ?? null, prev_is_task: fromBool(t.prev_is_task ?? 0),
});

const hhmm = (v) => (v ? String(v).slice(0, 5) : null);

// Groups a task list by direction (1 outbound, 2 return), keeping seq order: what the station list shows.
export function groupByDirection(tasks) {
  const groups = [];
  for (const t of [...tasks].sort((a, b) => a.seq - b.seq)) {
    let g = groups.find((x) => x.direction === t.direction);
    if (!g) groups.push((g = { direction: t.direction, train_no: t.train_no, tasks: [] }));
    g.tasks.push(t);
  }
  return groups.sort((a, b) => a.direction - b.direction);
}

const routeOf = (json) => {
  let list;
  try { list = typeof json === 'string' ? JSON.parse(json) : json; } catch { list = null; }
  const seen = new Set();
  return (Array.isArray(list) ? list : []).filter((r) => r?.code && !seen.has(r.code) && seen.add(r.code))
    .map((r) => ({ code: String(r.code), name: r.name ?? null }));
};

export function createStationActivityRepository(db, { journeys }) {
  // Per direction, the stations of that leg's train route (the server accepts any of them): what an emergency
  // station is chosen from, and checked against, on this device.
  async function journeyRoute(journeyId) {
    const [j] = await db.query('SELECT train_id, linked_train_id FROM journeys WHERE id = ?', [journeyId]);
    if (!j) return {};
    const out = {};
    for (const [direction, trainId] of [[1, j.train_id], [2, j.linked_train_id]]) {
      if (!trainId) continue;
      const [t] = await db.query('SELECT id, train_no, route_stations FROM trains WHERE id = ?', [trainId]);
      if (t) out[direction] = { train: t, halts: routeOf(t.route_stations) };
    }
    return out;
  }

  // The task of a station the crew adds (prepareCapture): the one already listed for it, else a new row.
  async function emergencyTask(p, journey, activity, now) {
    const es = p.emergency_station;
    if (!es || typeof es !== 'object' || Object.keys(es).some((k) => k !== 'station_code' && k !== 'direction')) {
      throw new LocalRuleError('invalid_value', 'emergency_station must be { station_code, direction }.');
    }
    const code = String(es.station_code ?? '').trim().toUpperCase();
    const direction = Number(es.direction);
    if (!code || code.length > 8 || (direction !== 1 && direction !== 2)) throw new LocalRuleError('invalid_value', 'Choose a station of the journey.');
    const [listed] = await db.query(
      'SELECT * FROM journey_station_tasks WHERE journey_id = ? AND activity_type = ? AND direction = ? AND station_code = ?',
      [journey.id, activity, direction, code]);
    if (listed) return { task: taskOut(listed), statements: [] };
    const leg = (await journeyRoute(journey.id))[direction];
    const halt = leg?.halts.find((h) => h.code === code);
    if (!halt) throw new LocalRuleError('station_not_on_route', "The station is not on this journey's route.");
    const [{ last } = {}] = await db.query('SELECT MAX(seq) AS last FROM journey_station_tasks WHERE journey_id = ? AND activity_type = ?', [journey.id, activity]);
    const row = {
      id: p.task_id, journey_id: journey.id, activity_type: activity, direction, train_id: leg.train.id, train_no: leg.train.train_no,
      station_code: code, station_name: halt.name, seq: Number(last ?? 0) + 1, is_active: 1, is_emergency: 1, prev_is_task: 0,
      sync_status: 'pending', created_at: now, updated_at: now,
    };
    return { task: taskOut(row), statements: [insertStatement('journey_station_tasks', row)] };
  }

  async function names(ids) {
    const unique = [...new Set(ids.filter(Boolean))];
    if (!unique.length) return {};
    const rows = await db.query(`SELECT id, name FROM user_profiles WHERE id IN (${placeholders(unique)})`, unique);
    return Object.fromEntries(rows.map((r) => [r.id, r.name]));
  }

  async function photosFor(recordIds) {
    if (!recordIds.length) return [];
    return db.query(`SELECT * FROM station_activity_photos WHERE record_id IN (${placeholders(recordIds)}) ORDER BY position`, recordIds);
  }

  async function remarksRequired(trainId, activity) {
    if (!trainId) return false;
    const [c] = await db.query('SELECT remarks_required FROM train_activities WHERE train_id = ? AND activity_type = ?', [trainId, activity]);
    return fromBool(c?.remarks_required);
  }

  const repo = {
    // Validates a capture against what this device knows, mirroring services/station_activities.create. The
    // rights (activity's submit, office module, journey staff) are checked before this by authorizeCapture.
    async prepareCapture(p, { actor, policy, nowMs, now, today }) {
      const extra = Object.keys(p).filter((k) => !PAYLOAD_FIELDS.has(k));
      if (extra.length) throw new LocalRuleError('invalid_value', `Not part of a station activity record: ${extra.join(', ')}.`);
      requireUuid(p.id, 'id');
      requireUuid(p.journey_id, 'journey_id');
      requireUuid(p.task_id, 'task_id');
      const activity = requireActivity(p.activity_type);
      const capturedOn = requireDeviceTimestamp(p.device_timestamp, nowMs);
      const journey = await journeys.get(p.journey_id, today);
      requireCaptureWindow(journey, capturedOn);
      // services/journeys.check_capture_window: a journey closes for late records after the division's grace.
      if (today > addDays(journey.end_date, Number(policy?.attendance_late_grace_days ?? 1))) {
        throw new LocalRuleError('journey_closed', 'This journey is closed for late records.');
      }
      let task = await repo.getTask(p.task_id);
      let added = [];
      if (!task && p.emergency_station != null) ({ task, statements: added } = await emergencyTask(p, journey, activity, now));
      if (!task || task.journey_id !== journey.id) throw new LocalRuleError('task_not_found', 'This station is not one of the journey\'s tasks.');
      if (task.activity_type !== activity) throw new LocalRuleError('task_activity_mismatch', 'This station belongs to the other activity.');

      const remarks = optionalText(p.remarks, 'Remarks', REMARKS_MAX);
      if (!remarks && (await remarksRequired(task.train_id, activity))) {
        throw new LocalRuleError('remarks_required', 'Remarks are required for this train.');
      }
      if (!LOCATION_STATUSES.includes(p.location_status)) throw new LocalRuleError('invalid_value', 'location_status must be ok, denied or unavailable.');
      let gps = { latitude: null, longitude: null, gps_accuracy_m: null };
      if (p.location_status === 'ok') gps = requireGps(p);
      else if (p.latitude != null || p.longitude != null || p.gps_accuracy_m != null) {
        throw new LocalRuleError('invalid_value', 'No coordinates without a location fix.');
      }
      const photos = Array.isArray(p.photo_media_ids) ? p.photo_media_ids : [];
      if (photos.length < MIN_PHOTOS || photos.length > MAX_PHOTOS) {
        throw new LocalRuleError('photos_required', `Take ${MIN_PHOTOS} to ${MAX_PHOTOS} photos.`);
      }
      if (new Set(photos).size !== photos.length || !photos.every((id) => UUID_RE.test(String(id)))) {
        throw new LocalRuleError('invalid_value', 'Photos must be distinct.');
      }

      const row = {
        id: p.id, journey_id: journey.id, task_id: task.id, division_id: journey.division_id, activity_type: activity,
        station_code: task.station_code, remarks, device_timestamp: p.device_timestamp, captured_on: capturedOn, ...gps,
        gps_timestamp: p.gps_timestamp ?? null, location_status: p.location_status,
        location_name: p.location_status === 'ok' ? optionalText(p.location_name, 'Place name', 300) : null, created_by_id: actor?.id ?? null,
        origin: 'local', sync_status: 'pending', created_at: now, updated_at: now,
      };
      return {
        row,
        divisionId: journey.division_id,
        statements: [
          ...added,
          insertStatement('station_activity_records', row),
          ...photos.map((mediaId, i) => insertStatement('station_activity_photos', { record_id: row.id, media_id: mediaId, position: i + 1, created_at: now })),
        ],
      };
    },

    // ---- pulled from the server ----

    // A task from GET /sync/changes journey_station_tasks or GET /journeys/{id}/activities/{type}.
    taskStatement(t, now) {
      return upsertStatement('journey_station_tasks', {
        id: t.id, journey_id: t.journey_id, activity_type: t.activity_type, direction: t.direction, train_id: t.train_id ?? null,
        train_no: t.train_no, station_code: t.station_code, station_name: t.station_name ?? null, seq: t.seq,
        planned_date: t.planned_date ?? null, planned_arrival: t.planned_arrival ? String(t.planned_arrival).slice(0, 5) : null,
        planned_departure: t.planned_departure ? String(t.planned_departure).slice(0, 5) : null, is_active: bool(t.is_active ?? true),
        is_emergency: bool(t.is_emergency ?? false),
        prev_station_code: t.prev_station_code ?? null, prev_station_name: t.prev_station_name ?? null,
        prev_planned_date: t.prev_planned_date ?? null, prev_planned_arrival: hhmm(t.prev_planned_arrival),
        prev_planned_departure: hhmm(t.prev_planned_departure), prev_latitude: t.prev_latitude ?? null,
        prev_longitude: t.prev_longitude ?? null, prev_is_task: bool(t.prev_is_task ?? false),
        sync_status: 'synced', server_updated_at: t.updated_at ?? null, created_at: now, updated_at: now,
      });
    },

    // A record the server holds (anyone's) and its photo links. Never overwrites a row this device has not
    // delivered yet: a new row is inserted; an existing one takes the server's findings only once it is synced.
    // Captured facts are immutable (trg_station_records_immutable), so they are never rewritten.
    serverRecordStatements(r, photos, now) {
      return [
        insertStatement('station_activity_records', {
          id: r.id, journey_id: r.journey_id, task_id: r.task_id, division_id: r.division_id, activity_type: r.activity_type,
          station_code: r.station_code, remarks: r.remarks ?? null, device_timestamp: r.device_timestamp,
          captured_on: r.device_timestamp ? istDate(r.device_timestamp) : null,
          latitude: r.latitude ?? null, longitude: r.longitude ?? null, gps_accuracy_m: r.gps_accuracy_m ?? null,
          gps_timestamp: r.gps_timestamp ?? null, location_status: r.location_status, location_name: r.location_name ?? null,
          station_distance_m: r.station_distance_m ?? null,
          risk_flags: r.risk_flags ? JSON.stringify(r.risk_flags) : null, device_id: null, created_by_id: r.created_by_id ?? null,
          origin: 'server', server_timestamp: r.server_timestamp ?? null, synced_at: now, sync_status: 'synced',
          created_at: now, updated_at: now,
        }, { orIgnore: true }),
        {
          sql: `UPDATE station_activity_records SET server_timestamp = COALESCE(?, server_timestamp), risk_flags = ?,
                  station_distance_m = ?, updated_at = ? WHERE id = ? AND sync_status = 'synced'`,
          params: [r.server_timestamp ?? null, r.risk_flags ? JSON.stringify(r.risk_flags) : null, r.station_distance_m ?? null, now, r.id],
        },
        ...photos.map((ph) => insertStatement('station_activity_photos', {
          record_id: r.id, media_id: ph.media_id, position: ph.position, created_at: now,
        }, { orIgnore: true })),
      ];
    },

    // ---- reads ----

    async getTask(id) {
      const [t] = await db.query('SELECT * FROM journey_station_tasks WHERE id = ?', [id]);
      return t ? taskOut(t) : null;
    },

    async get(id) {
      const [r] = await db.query('SELECT * FROM station_activity_records WHERE id = ?', [id]);
      return r ? recordOut(r, await photosFor([id]), await names([r.created_by_id])) : null;
    },

    // Same shape as GET /journeys/{id}/activities/{type}, plus each record's sync state. Stations in seq order;
    // an inactive one only when somebody recorded it. Records the server refused do not make a station done.
    async journeyActivity(journeyId, activity) {
      requireActivity(activity);
      const [tasks, records] = await Promise.all([
        db.query('SELECT * FROM journey_station_tasks WHERE journey_id = ? AND activity_type = ? ORDER BY seq', [journeyId, activity]),
        db.query('SELECT * FROM station_activity_records WHERE journey_id = ? AND activity_type = ? ORDER BY device_timestamp', [journeyId, activity]),
      ]);
      const [photos, who] = await Promise.all([photosFor(records.map((r) => r.id)), names(records.map((r) => r.created_by_id))]);
      const byTask = new Map();
      for (const r of records) {
        if (!byTask.has(r.task_id)) byTask.set(r.task_id, []);
        byTask.get(r.task_id).push(recordOut(r, photos, who));
      }
      const isLive = (r) => r.sync_status !== 'rejected' && r.sync_status !== 'conflict';
      const shown = tasks.map(taskOut).filter((t) => t.is_active || byTask.has(t.id));
      const out = shown.map((t) => {
        const recs = byTask.get(t.id) ?? [];
        return { ...t, status: recs.some(isLive) ? 'done' : 'pending', records: recs };
      });
      const remarks = {};
      for (const t of shown) if (!(t.direction in remarks)) remarks[t.direction] = await remarksRequired(t.train_id, activity);
      const route = Object.fromEntries(Object.entries(await journeyRoute(journeyId)).map(([d, leg]) => [d, leg.halts]));
      return {
        journey_id: journeyId, activity_type: activity, remarks_required: remarks,
        done: out.filter((t) => t.status === 'done').length, total: out.length, tasks: out, route,
      };
    },

    // Adds this device's unsynced records to a server answer of GET /journeys/{id}/activities/{type}.
    // Also adds the emergency stations added here that the server does not have yet.
    async overlay(journeyId, activity, data) {
      if (!data?.tasks) return data;
      const pending = await db.query(
        `SELECT * FROM station_activity_records WHERE journey_id = ? AND activity_type = ? AND sync_status != 'synced'`,
        [journeyId, activity]);
      if (!pending.length) return data;
      const [photos, who] = await Promise.all([photosFor(pending.map((r) => r.id)), names(pending.map((r) => r.created_by_id))]);
      const known = new Set(data.tasks.flatMap((t) => (t.records ?? []).map((r) => r.id)));
      const listed = new Set(data.tasks.map((t) => t.id));
      const missing = [...new Set(pending.map((r) => r.task_id))].filter((id) => !listed.has(id));
      const added = missing.length ? await db.query(
        `SELECT * FROM journey_station_tasks WHERE id IN (${placeholders(missing)}) AND journey_id = ? AND activity_type = ?`,
        [...missing, journeyId, activity]) : [];
      const tasks = [...data.tasks, ...added.map((t) => ({ ...taskOut(t), status: 'pending', records: [] }))].map((t) => {
        const mine = pending.filter((r) => r.task_id === t.id && !known.has(r.id)).map((r) => recordOut(r, photos, who));
        if (!mine.length) return t;
        const records = [...(t.records ?? []), ...mine];
        const live = records.some((r) => r.sync_status !== 'rejected' && r.sync_status !== 'conflict');
        return { ...t, records, status: live ? 'done' : t.status };
      });
      return { ...data, tasks, done: tasks.filter((t) => t.status === 'done').length, total: tasks.length };
    },

    // { garbage: { done, total }, watering: { done, total } } for the journey screen's rows.
    async counts(journeyId) {
      const out = {};
      for (const a of ACTIVITY_TYPES) {
        const { done, total } = await repo.journeyActivity(journeyId, a);
        out[a] = { done, total };
      }
      return out;
    },

    // Station alerts (services/stationAlerts.js): the active, not yet done stations of these journeys that have
    // a halt before them to alert at. Done as on the station list: any live record, anyone's on the crew.
    async alertTasks(journeyIds) {
      if (!journeyIds.length) return [];
      const rows = await db.query(
        `SELECT t.* FROM journey_station_tasks t
         WHERE t.journey_id IN (${placeholders(journeyIds)}) AND t.is_active = 1 AND t.prev_station_code IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM station_activity_records r WHERE r.task_id = t.id AND r.${LIVE})
         ORDER BY t.journey_id, t.activity_type, t.seq`, journeyIds);
      return rows.map(taskOut);
    },

    // Rows for the offline station-wise report (localReports.stationActivities).
    async reportRows({ divisions, activity }) {
      if (!divisions.length) return { tasks: [], records: [], photos: [], names: {} };
      const tasks = await db.query(
        `SELECT t.*, j.division_id, j.journey_date, j.train_id AS journey_train_id, j.linked_train_id
         FROM journey_station_tasks t JOIN journeys j ON j.id = t.journey_id
         WHERE j.division_id IN (${placeholders(divisions)}) AND t.activity_type = ?`, [...divisions, activity]);
      const records = await db.query(
        `SELECT * FROM station_activity_records WHERE activity_type = ? AND ${LIVE} AND division_id IN (${placeholders(divisions)})
         ORDER BY device_timestamp`, [activity, ...divisions]);
      return { tasks, records, photos: await photosFor(records.map((r) => r.id)), names: await names(records.map((r) => r.created_by_id)) };
    },
  };
  return repo;
}
