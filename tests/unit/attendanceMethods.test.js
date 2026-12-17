// Attendance by face, by fingerprint, or both (policy attendance_methods): offline SQLite storage,
// unlinked stage order per method, v23 database upgrade, journeyStatus/overlayStatus and journeySummary.
import { describe, expect, it } from 'vitest';
import { createMemoryDb } from '../helpers/memoryDb.js';
import { IDS, attendancePayload, changesFixture, seededStore, uid } from '../helpers/operationalFixtures.js';
import { MIGRATIONS, runMigrations } from '../../src/database/migrations.js';
import { attendanceCells, methodsOf, nextStageFor } from '../../src/database/attendanceRepository.js';
import { LEGACY_STAGES } from '../../src/utils/attendanceStages.js';

const withMethods = (attendance_methods, extra = {}) => {
  const c = changesFixture();
  c.policies = Object.fromEntries(
    Object.entries(c.policies).map(([d, p]) => [d, { ...p, attendance_methods, fingerprint_match_score: 40, ...extra }]),
  );
  return c;
};

const fingerCapture = (stage, extra = {}) => attendancePayload({
  stage,
  method: 'fingerprint',
  photo_media_id: null,
  fingerprint_score: 82,
  fingerprint_matcher: 'acpl_ast300',
  fingerprint_finger: 'right_index',
  ...extra,
});

const statusFor = async (store, employeeId = IDS.janitor1) =>
  (await store.attendance.journeyStatus(IDS.journey)).find((r) => r.employee_id === employeeId);

describe('attendance methods (face, fingerprint, or both) offline', () => {
  it('keeps face and fingerprint unlinked in "both" mode with independent stage order and completion', async () => {
    const { store, db } = await seededStore();
    await store.ingestChanges(withMethods('both'));

    // Marking face stage 1 and stage 2 unlocks face stage 3 only; fingerprint stays locked at stage 2+.
    await store.capture(attendancePayload({ stage: 1, method: 'face' }));
    await store.capture(attendancePayload({ stage: 2, method: 'face' }));

    let jan = await statusFor(store);
    expect(jan.methods).toEqual(['face', 'fingerprint']);
    expect(jan.stages.map((c) => c.status)).toEqual(['pending', 'pending', 'next', 'locked', 'locked']);
    expect(jan.fingerprint_stages.map((c) => c.status)).toEqual(['next', 'locked', 'locked', 'locked', 'locked']);
    expect(jan.completed).toBe(false);

    // Fingerprint stage 2 is still blocked by stage_order because fingerprint stage 1 is not marked yet.
    await expect(store.capture(fingerCapture(2))).rejects.toMatchObject({ code: 'stage_order' });

    // Marking fingerprint stage 1 needs no photo and shares stage 1 peacefully with the face record.
    await store.capture(fingerCapture(1));
    await expect(store.capture(fingerCapture(1))).rejects.toMatchObject({ code: 'duplicate_attendance' });

    jan = await statusFor(store);
    expect(jan.stages.map((c) => c.status)).toEqual(['pending', 'pending', 'next', 'locked', 'locked']);
    expect(jan.fingerprint_stages.map((c) => c.status)).toEqual(['pending', 'next', 'locked', 'locked', 'locked']);
    expect(jan.completed).toBe(false);

    // Finish all 5 face stages + first 4 fingerprint stages -> still incomplete (needs both tracks).
    for (const st of [3, 4, 5]) await store.capture(attendancePayload({ stage: st, method: 'face' }));
    for (const st of [2, 3, 4]) await store.capture(fingerCapture(st));
    expect((await store.journeySummary(IDS.journey))).toMatchObject({
      attendance_records: 9, staff_fully_attended: 0,
    });

    await store.capture(fingerCapture(5));
    const done = await store.journeySummary(IDS.journey);
    expect(done).toMatchObject({ attendance_records: 10, staff_fully_attended: 1 });
    const saved = await db.query('SELECT stage, method FROM attendance_records WHERE employee_id = ? ORDER BY method, stage', [IDS.janitor1]);
    expect(saved).toHaveLength(10);
  });

  it('refuses disallowed methods in "face" and "fingerprint" only divisions and validates fingerprint scans', async () => {
    const { store } = await seededStore();

    // Fingerprint-only rejects face captures and accepts fingerprint without a photo.
    await store.ingestChanges(withMethods('fingerprint'));
    await expect(store.capture(attendancePayload({ stage: 1, method: 'face' }))).rejects.toMatchObject({ code: 'attendance_method_not_allowed' });
    await expect(store.capture(attendancePayload({ stage: 1, method: 'fingerprint', photo_media_id: null }))).rejects.toMatchObject({ code: 'fingerprint_not_verified' });
    await expect(store.capture(fingerCapture(1, { fingerprint_score: 35 }))).rejects.toMatchObject({ code: 'fingerprint_mismatch' });
    await store.capture(fingerCapture(1));
    expect((await statusFor(store)).methods).toEqual(['fingerprint']);
    expect((await statusFor(store)).fingerprint_stages.map((c) => c.status)).toEqual(['pending', 'next', 'locked', 'locked', 'locked']);

    // Face-only refuses explicit method: 'fingerprint', while still supporting legacy alternative switch.
    await store.ingestChanges(withMethods('face', { attendance_fingerprint_verification: true, attendance_photo_required: false }));
    await expect(store.capture(fingerCapture(2))).rejects.toMatchObject({ code: 'attendance_method_not_allowed' });
    expect(methodsOf({ attendance_methods: 'unknown' })).toEqual(['face']);
    const legacy = attendancePayload({
      stage: 1, photo_media_id: null, fingerprint_score: 80, fingerprint_matcher: 'acpl_ast300',
    });
    await store.capture(legacy);
    expect(await store.attendance.get(legacy.payload.id)).toMatchObject({ method: 'face', identified_by: 'fingerprint' });
  });

  it('ingests server stages and fingerprint_stages and overlays pending captures independently', async () => {
    const { store } = await seededStore();
    await store.ingestChanges(withMethods('both'));
    const mk = (list) => LEGACY_STAGES.map((s) => ({
      ...s,
      status: list[s.stage - 1],
      attendance_id: list[s.stage - 1] === 'taken' ? uid(600 + (list === faceStates ? s.stage : 10 + s.stage)) : null,
    }));
    const faceStates = ['taken', 'next', 'locked', 'locked', 'locked'];
    const fingerStates = ['next', 'locked', 'locked', 'locked', 'locked'];
    const server = [{
      employee_id: IDS.janitor1, name: 'Sunita Devi', emp_id: 'EMP1', role_id: 5,
      methods: ['face', 'fingerprint'], stages: mk(faceStates), fingerprint_stages: mk(fingerStates), completed: false,
    }];

    await store.ingestResponse('GET', `/attendance/journeys/${IDS.journey}/status`, server);
    expect(await store.attendance.get(uid(601))).toMatchObject({ method: 'face', stage: 1, sync_status: 'synced' });

    // Record local fingerprint stage 1 while server still knows only face stage 1.
    await store.capture(fingerCapture(1));
    const [row] = await store.attendance.overlayStatus(IDS.journey, server);
    expect(row.stages.map((c) => c.status)).toEqual(['taken', 'next', 'locked', 'locked', 'locked']);
    expect(row.fingerprint_stages.map((c) => c.status)).toEqual(['pending', 'next', 'locked', 'locked', 'locked']);
    expect(row.completed).toBe(false);
  });

  it('skips missed stages in nextStageFor for group attendance', () => {
    const { stages } = attendanceCells(LEGACY_STAGES, new Map([[2, 't2']]), new Map(), { missed: new Set([1]) });
    expect(nextStageFor({ stages })).toBe(3);
  });

  it('v23 upgrades a v22 database keeping existing records and allowing one record per stage and method', async () => {
    const db = await createMemoryDb({ migrate: false });
    for (const m of MIGRATIONS.filter((x) => x.version <= 22)) {
      const statements = m.prepare ? await m.prepare(db) : m.statements;
      await db.transaction([...statements.map((x) => (typeof x === 'string' ? { sql: x } : x)), { sql: `PRAGMA user_version = ${m.version}` }]);
    }
    await db.run('PRAGMA foreign_keys = OFF');
    await db.run(`INSERT INTO attendance_records (id, journey_id, division_id, employee_id, stage, identified_by, origin, sync_status, created_at, updated_at)
      VALUES ('f1', 'j1', 'd1', 'e1', 1, 'face', 'server', 'synced', 't', 't'),
             ('fp1', 'j1', 'd1', 'e1', 2, 'fingerprint', 'server', 'synced', 't', 't')`);

    expect(await runMigrations(db)).toMatchObject({ from: 22, to: 42, applied: [23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42] });
    expect(await db.query('SELECT id, method FROM attendance_records ORDER BY stage')).toEqual([
      { id: 'f1', method: 'face' },
      { id: 'fp1', method: 'fingerprint' },
    ]);

    // Same stage now holds one face AND one fingerprint record, but rejects duplicates per method or unknown method.
    await db.run(`INSERT INTO attendance_records (id, journey_id, division_id, employee_id, stage, method, origin, sync_status, created_at, updated_at)
      VALUES ('fp-at-1', 'j1', 'd1', 'e1', 1, 'fingerprint', 'local', 'pending', 't', 't')`);
    await expect(db.run(`INSERT INTO attendance_records (id, journey_id, division_id, employee_id, stage, method, origin, sync_status, created_at, updated_at)
      VALUES ('fp-dup', 'j1', 'd1', 'e1', 1, 'fingerprint', 'local', 'pending', 't', 't')`)).rejects.toThrow(/UNIQUE/);
    await expect(db.run(`INSERT INTO attendance_records (id, journey_id, division_id, employee_id, stage, method, origin, sync_status, created_at, updated_at)
      VALUES ('bad-m', 'j1', 'd1', 'e1', 3, 'iris', 'local', 'pending', 't', 't')`)).rejects.toThrow(/CHECK/);
  });
});
