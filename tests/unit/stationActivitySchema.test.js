// Station activities (garbage collection, carriage watering): the v24 device schema (backend 0032).
import { describe, expect, it } from 'vitest';
import { createMemoryDb } from '../helpers/memoryDb.js';
import { MIGRATIONS, runMigrations } from '../../src/database/migrations.js';
import { IDS, uid, seededStore } from '../helpers/operationalFixtures.js';

const T = '2026-11-04T06:00:00.000Z';
const TASK = uid(5000);
const RECORD = uid(5001);

async function migrateTo(db, version) {
  for (const m of MIGRATIONS.filter((x) => x.version <= version)) {
    const statements = m.prepare ? await m.prepare(db) : m.statements;
    await db.transaction([...statements.map((s) => (typeof s === 'string' ? { sql: s } : s)), { sql: `PRAGMA user_version = ${m.version}` }]);
  }
}

const media = (id, kind) => db => db.run(
  `INSERT INTO media_files (id, kind, mime_type, size_bytes, sha256, storage_path, created_at, updated_at)
   VALUES (?, ?, 'image/jpeg', 10, ?, ?, ?, ?)`, [id, kind, 'a'.repeat(64), `media/${id}`, T, T]);

const task = (db, extra = {}) => {
  const row = {
    id: TASK, journey_id: IDS.journey, activity_type: 'garbage', direction: 1, train_id: IDS.train, train_no: '12951',
    station_code: 'BRC', station_name: 'Vadodara Jn', seq: 1, created_at: T, updated_at: T, ...extra,
  };
  const cols = Object.keys(row);
  return db.run(`INSERT INTO journey_station_tasks (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, Object.values(row));
};

const record = (db, extra = {}) => {
  const row = {
    id: RECORD, journey_id: IDS.journey, task_id: TASK, division_id: IDS.division, activity_type: 'garbage', station_code: 'BRC',
    remarks: 'Bins emptied', device_timestamp: '2026-11-04T11:00:00+05:30', captured_on: '2026-11-04', latitude: 22.31,
    longitude: 73.18, gps_accuracy_m: 9, location_status: 'ok', created_by_id: IDS.janitor1, created_at: T, updated_at: T, ...extra,
  };
  const cols = Object.keys(row);
  return db.run(`INSERT INTO station_activity_records (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, Object.values(row));
};

describe('v24 station activities schema', () => {
  it('upgrades a v22 database, keeping its media and accepting the new photo kinds', async () => {
    const db = await createMemoryDb({ migrate: false });
    await migrateTo(db, 22);
    await media(uid(9001), 'complaint_attachment')(db);
    await expect(media(uid(9002), 'garbage_photo')(db)).rejects.toThrow(/CHECK/);

    expect(await runMigrations(db)).toMatchObject({ from: 22, to: 42, applied: [23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42] });
    expect(await db.query('SELECT id, kind FROM media_files')).toEqual([{ id: uid(9001), kind: 'complaint_attachment' }]);
    await media(uid(9002), 'garbage_photo')(db);
    await media(uid(9003), 'watering_photo')(db);
    await expect(media(uid(9004), 'some_video')(db)).rejects.toThrow(/CHECK/);
    expect(await db.query('PRAGMA integrity_check')).toEqual([{ integrity_check: 'ok' }]);
  });

  it('keeps one configuration row per train and activity, and one station per activity', async () => {
    const { db } = await seededStore();
    const cfg = (type) => db.run(`INSERT INTO train_activities (train_id, activity_type, enabled, created_at, updated_at)
      VALUES (?, ?, 1, ?, ?)`, [IDS.train, type, T, T]);
    await cfg('garbage');
    await cfg('watering');
    await expect(cfg('garbage')).rejects.toThrow(/UNIQUE/);
    await expect(cfg('sweeping')).rejects.toThrow(/CHECK/);
    const station = (id, code) => db.run(`INSERT INTO train_activity_stations (id, train_id, activity_type, station_code, seq, created_at, updated_at)
      VALUES (?, ?, 'garbage', ?, 1, ?, ?)`, [id, IDS.train, code, T, T]);
    await station(uid(6001), 'BRC');
    await expect(station(uid(6002), 'BRC')).rejects.toThrow(/UNIQUE/);
  });

  it('ties a task to a known journey, once per activity, direction and station', async () => {
    const { db } = await seededStore();
    await expect(task(db, { journey_id: uid(999) })).rejects.toThrow(/FOREIGN KEY/);
    await task(db);
    await expect(task(db, { id: uid(5002) })).rejects.toThrow(/UNIQUE/);
    // The same station on the return leg is its own task.
    await task(db, { id: uid(5002), direction: 2, train_id: IDS.linkedTrain, train_no: '12952' });
    await expect(task(db, { id: uid(5003), direction: 3 })).rejects.toThrow(/CHECK/);
  });

  it('requires coordinates exactly when a location fix was taken', async () => {
    const { db } = await seededStore();
    await task(db);
    await expect(record(db, { latitude: null, longitude: null })).rejects.toThrow(/CHECK/);
    await expect(record(db, { location_status: 'denied' })).rejects.toThrow(/CHECK/);
    await record(db, { location_status: 'denied', latitude: null, longitude: null, gps_accuracy_m: null });
    await expect(record(db, { id: uid(5009), task_id: uid(404) })).rejects.toThrow(/FOREIGN KEY/);
    await expect(record(db, { id: uid(5009), remarks: 'x'.repeat(501) })).rejects.toThrow(/CHECK/);
  });

  it('never changes a captured record, but lets its sync state move on', async () => {
    const { db } = await seededStore();
    await task(db);
    await record(db);
    await expect(db.run("UPDATE station_activity_records SET remarks = 'edited' WHERE id = ?", [RECORD])).rejects.toThrow(/immutable/);
    await expect(db.run('UPDATE station_activity_records SET latitude = 1 WHERE id = ?', [RECORD])).rejects.toThrow(/immutable/);
    await db.run("UPDATE station_activity_records SET sync_status = 'synced', synced_at = ?, server_timestamp = ? WHERE id = ?", [T, T, RECORD]);
    expect((await db.query('SELECT sync_status FROM station_activity_records'))[0].sync_status).toBe('synced');
  });

  it('holds up to five photos in order, removed with their record', async () => {
    const { db } = await seededStore();
    await task(db);
    await record(db);
    const photo = (n, position = n) => db.run('INSERT INTO station_activity_photos (record_id, media_id, position, created_at) VALUES (?, ?, ?, ?)',
      [RECORD, uid(7000 + n), position, T]);
    for (const n of [1, 2, 3, 4, 5]) await photo(n);
    await expect(photo(6)).rejects.toThrow(/CHECK/);
    await expect(photo(7, 1)).rejects.toThrow(/UNIQUE/);
    // A crew member's photo stays on the server: no media_files row is needed for it.
    expect(await db.query('SELECT COUNT(*) AS n FROM station_activity_photos')).toEqual([{ n: 5 }]);
    await db.run('DELETE FROM station_activity_records WHERE id = ?', [RECORD]);
    expect(await db.query('SELECT COUNT(*) AS n FROM station_activity_photos')).toEqual([{ n: 0 }]);
  });
});
