// Staff attendance by stage. A journey's stages are its own (journeys.attendance_stages): Source, the
// train's configured attendance stations in route order, End -- or the original five stages when the train
// has no station-wise configuration (utils/attendanceStages.js).
// A division marks attendance by face, by fingerprint, or both (policy attendance_methods). Each method is its
// own attendance: one record per stage and method, and its own order -- a face opens the next face, a
// fingerprint the next fingerprint, never one the other (backend services/attendance.create).
// Rules: the employee must be allocated to the journey, stages are recorded in order, and each stage at most
// once per method. Uniqueness is also enforced by idx_attendance_slot, so two captures cannot both succeed.
import { LocalRuleError } from './errors.js';
import { requireCaptureWindow, requireDeviceTimestamp, requireGps, requireInt, requireUuid } from './captureRules.js';
import { insertStatement, placeholders } from './sqlHelpers.js';
import { closedByLater, legOver, nextStages, stageMissed, stagesOf, waitsFor } from '../utils/attendanceStages.js';
import { isOutside, outsideMessage, stageRouteCheck, trainPosition } from '../utils/routeWindow.js';

// A local row in the shape of the backend AttendanceOut, plus where it stands between device and server.
// Rows stored from a server status grid carry only their slot; their details stay on the server.
export const attendanceOut = (r) => ({
  id: r.id, journey_id: r.journey_id, division_id: r.division_id, employee_id: r.employee_id, stage: r.stage,
  method: r.method ?? 'face', station_code: r.station_code ?? null, stage_label: r.stage_label ?? null,
  device_timestamp: r.device_timestamp, server_timestamp: r.server_timestamp, latitude: r.latitude, longitude: r.longitude,
  gps_accuracy_m: r.gps_accuracy_m, photo_media_id: r.photo_media_id, group_submission_id: r.group_submission_id ?? null, identified_by: r.identified_by ?? null, created_by_id: r.recorded_by_id,
  verification_status: r.verification_status, verified_by_id: null, review_remarks: null,
  origin: r.origin, sync_status: r.sync_status, last_sync_error: r.last_sync_error,
});
// How a capture established identity, as the server records it (attendance._check_identity).
const identifiedBy = (p) => (p.group_photo ? 'group_photo'
  : typeof p.fingerprint_score === 'number' ? 'fingerprint' : typeof p.face_distance === 'number' ? 'face' : null);

// The division's attendance methods (policy attendance_methods): ['face'], ['fingerprint'] or both.
const METHODS = { face: ['face'], fingerprint: ['fingerprint'], both: ['face', 'fingerprint'] };
export const methodsOf = (policy) => METHODS[policy?.attendance_methods] ?? ['face'];
// Which attendance a capture is (backend services/attendance._method_of).
const methodOf = (p, policy) => (p.method ? p.method
  : typeof p.fingerprint_score !== 'number' ? 'face'
    : methodsOf(policy).length === 1 && methodsOf(policy)[0] === 'face' && policy?.attendance_fingerprint_verification ? 'face'
      : 'fingerprint');

// The employee's own next stage from a status row (server or local grid): the first stage that is
// neither taken, saved on this device, nor in `extraDone` (stages just submitted and not yet reloaded).
// Progress is per employee, so a group capture asks this of each member separately. null = all done.
export function nextStageFor(row, extraDone = () => false) {
  for (const c of row.stages ?? []) {
    if (c.status === 'taken' || c.status === 'pending' || c.status === 'missed' || extraDone(c.stage)) continue;
    return c.stage;
  }
  return null;
}

const LIVE = "sync_status NOT IN ('rejected', 'conflict')";

// The stage descriptors of a status row's cells (they carry the journey's stage list).
const planOf = (cells) => cells.map(({
  stage, kind = null, label = null, station_code = null, station_name = null,
  valid_until_name = null, closes_time = null, closes_day = null, leg = null, leg_ends_time = null, leg_ends_day = null,
}) => ({ stage, kind, label, station_code, station_name, valid_until_name, closes_time, closes_day, leg, leg_ends_time, leg_ends_day }));

// Which way the train is going for one person's timeline (backend services/attendance.current_leg): back (2)
// once the last going stage of a round trip is taken, saved or missed -- or its return train has left (given
// the journey's date) -- or once a return stage is taken or saved; else out (1). Works on status cells, or on a
// plan with the stages `done` (taken or missed).
export function currentLeg(cells, done = null, journeyDate = null, nowMs = Date.now()) {
  const list = cells ?? [];
  const going = list.filter((c) => (c.leg ?? 1) === 1);
  if (!going.length || !list.some((c) => c.leg === 2)) return 1;
  const last = going[going.length - 1];
  const isDone = (c) => (done ? done.has(c.stage) : ['taken', 'pending'].includes(c.status));
  const over = isDone(last) || (!done && last.status === 'missed') || (journeyDate && legOver(journeyDate, last, nowMs))
    || list.some((c) => c.leg === 2 && isDone(c));
  return over ? 2 : 1;
}

// Cell states for one employee over the journey's stages. `taken` = acknowledged by the server,
// `pending` = saved on this device, `missed` = the train has left the stage's last station, so it can no
// longer be taken and the one after it opens instead. Each cell keeps its stage's name and station.
// `missed` needs the journey's date and the division's grace; without them nothing is ever missed, which
// is how a journey whose train has no timetable behaves.
export function attendanceCells(plan, taken, pending, { journeyDate = null, policy = null, nowMs, missed = null } = {}) {
  // A stage before one already taken (or saved) can never be taken any more: the train has gone past it
  // (on its own leg only, when the division judges the legs apart -- closedByLater).
  const done = [...taken.keys(), ...pending.keys()];
  // `missed` given: the server has already judged these, and its answer is kept rather than recomputed
  // against a device clock that may have drifted.
  const gone = (s) => !taken.has(s.stage) && !pending.has(s.stage)
    && (closedByLater(plan, s.stage, done, policy) || (missed ? missed.has(s.stage) : stageMissed(journeyDate, s, policy, nowMs)));
  const next = nextStages(plan.filter((s) => !taken.has(s.stage) && !pending.has(s.stage) && !gone(s)), policy);
  return {
    stages: plan.map((s) => {
      if (taken.has(s.stage)) return { ...s, status: 'taken', attendance_id: taken.get(s.stage) };
      if (pending.has(s.stage)) return { ...s, status: 'pending', attendance_id: pending.get(s.stage) };
      if (gone(s)) return { ...s, status: 'missed', attendance_id: null };
      return { ...s, status: next.has(s.stage) ? 'next' : 'locked', attendance_id: null };
    }),
    completed: next.size === 0 && [...pending.keys()].every((st) => taken.has(st)),
  };
}

// A status timeline as the train's live position shows it (routeWindow.trainPosition): stages it has passed are
// missed; stages it has not reached yet stay locked; the first stage still to take that it is at opens. Taken
// and saved-on-device stages are left as they are.
// A stage before the last one taken or saved is missed as well, whatever the server last said (on its own leg
// only, when the division's `policy` judges the legs apart).
export function withPassed(cells, passed = new Set(), ahead = new Set(), policy = null) {
  if (!cells?.length) return cells;
  const done = cells.filter((c) => c.status === 'taken' || c.status === 'pending').map((c) => c.stage);
  const open = (c) => c.status === 'next' || c.status === 'locked';
  const later = (c) => closedByLater(cells, c.stage, done, policy);
  if (!passed?.size && !ahead?.size && !cells.some((c) => open(c) && later(c))) return cells;
  const marked = cells.map((c) => (open(c) && (passed?.has(c.stage) || later(c)) ? { ...c, status: 'missed', passed: true } : c));
  const next = nextStages(marked.filter((c) => open(c) && !ahead.has(c.stage)), policy);
  return marked.map((c) => (open(c) ? { ...c, status: next.has(c.stage) ? 'next' : 'locked' } : c));
}

export function createAttendanceRepository(db, { journeys, masters }) {
  async function liveStages(journeyId, employeeId, method = 'face') {
    return db.query(
      `SELECT id, stage, sync_status FROM attendance_records WHERE journey_id = ? AND employee_id = ? AND method = ? AND ${LIVE}`,
      [journeyId, employeeId, method],
    );
  }

  return {
    // Validates a capture against local data and returns the statements that insert it.
    async prepareCapture(p, { actor, policy, nowMs, now, today }) {
      requireUuid(p.id, 'id');
      requireUuid(p.journey_id, 'journey_id');
      requireUuid(p.employee_id, 'employee_id');
      const capturedOn = requireDeviceTimestamp(p.device_timestamp, nowMs);
      const gps = requireGps(p);
      const journey = await journeys.get(p.journey_id, today);
      const plan = stagesOf(journey);
      const stage = requireInt(p.stage, 'stage', 1, plan.length);
      const planned = plan[stage - 1];
      // Backend attendance.create: the station the screen showed must still be this stage's station.
      if (p.station_code != null && p.station_code !== (planned.station_code ?? '')) {
        throw new LocalRuleError('attendance_plan_changed',
          `This journey's attendance stations have changed: stage ${stage} is now ${planned.label}. Capture again.`);
      }
      requireCaptureWindow(journey, capturedOn);
      // Backend attendance.check_route: a station stage is taken on its stretch of route. Checked here
      // offline against the window the journey carries; "flag" leaves it to the server to record.
      const route = stageRouteCheck(planned, gps, policy);
      if (route?.mode === 'block' && isOutside(route)) {
        throw new LocalRuleError('outside_route_window', outsideMessage(planned, route), { stage, ...route });
      }
      if (!(await journeys.isAllocated(journey.id, p.employee_id))) {
        throw new LocalRuleError('not_allocated', 'This employee is not allocated to the journey.');
      }
      // Backend _may_submit_for: the employee, the journey supervisor, or attendance.review in the division.
      const reviewer = actor?.permissions?.[journey.division_id]?.includes('attendance.review');
      if (actor && !reviewer && actor.id !== p.employee_id && actor.id !== journey.supervisor_id) {
        throw new LocalRuleError('forbidden', 'Only the employee, the journey supervisor or a reviewer may record this attendance.');
      }
      // Backend attendance.create: the capture must be one of the division's methods.
      const method = methodOf(p, policy);
      if (!methodsOf(policy).includes(method)) {
        throw new LocalRuleError('attendance_method_not_allowed', `This division does not mark attendance by ${method}.`);
      }
      if (method === 'fingerprint') {
        // Backend _check_fingerprint: a fingerprint attendance carries the scanner's verified match. The
        // fingerprint screen only submits after the match passed on this device.
        if (typeof p.fingerprint_score !== 'number' || !p.fingerprint_matcher) {
          throw new LocalRuleError('fingerprint_not_verified', 'A fingerprint attendance needs a verified fingerprint scan.');
        }
        if (p.fingerprint_score < (policy.fingerprint_match_score ?? 40)) {
          throw new LocalRuleError('fingerprint_mismatch', "The fingerprint does not match the employee's registered fingerprints.");
        }
      } else if ((policy.attendance_photo_required || policy.attendance_face_verification) && !p.photo_media_id) {
        throw new LocalRuleError('photo_required', 'A photograph is required for attendance.');
      }
      // Backend attendance._check_group_photo: a capture recognised in one photograph of a crew. It is
      // checked here in the same order as the server, so a crew marked offline is accepted or refused
      // on this device for the reason the server would give, rather than failing hours later at sync.
      if (p.group_photo) {
        if (!policy.attendance_group_photo) {
          throw new LocalRuleError('group_photo_not_allowed', 'Group photo attendance is not enabled for this division.');
        }
        if (!(journey.supervisor_id === actor?.id || reviewer)) {
          throw new LocalRuleError('group_photo_not_authorized', 'Only the journey supervisor or a reviewer may mark attendance from a group photo.');
        }
        // Only a face the device actually recognised carries a distance, and it still has to be within
        // the threshold; a person the supervisor named has none to judge.
        if (typeof p.face_distance === 'number') {
          // Backend _check_group_photo: the capture must carry a passed liveness -- someone in the crew was
          // seen moving in 3-D in the live preview. A printed picture or a screen alone is flat and never passes.
          if (p.security?.liveness !== 'passed') {
            throw new LocalRuleError('liveness_required', 'This face was not verified as a live person. A photo or a screen cannot be used for attendance.');
          }
          const profile = await masters?.getFaceProfile(p.employee_id);
          if (!profile || p.face_model !== profile.model) {
            throw new LocalRuleError('face_not_verified', "The group photo match does not refer to this employee's registered face.");
          }
          if (p.face_distance > policy.face_match_threshold) {
            throw new LocalRuleError('face_mismatch', "The group photo does not match the employee's registered face.");
          }
        }
      }
      // Backend attendance._check_face: registered face, same model, within the division's threshold.
      if (method === 'face' && !p.group_photo && policy.attendance_face_verification && typeof p.fingerprint_score !== 'number') {
        const profile = await masters?.getFaceProfile(p.employee_id);
        if (!profile) throw new LocalRuleError('face_not_enrolled', 'No registered face for this employee. An administrator must register it first.');
        if (typeof p.face_distance !== 'number' || p.face_model !== profile.model) {
          throw new LocalRuleError('face_not_verified', 'Face verification is required for attendance in this division.');
        }
        if (p.face_distance > policy.face_match_threshold) {
          throw new LocalRuleError('face_mismatch', "The photo does not match the employee's registered face.");
        }
      }
      const done = new Set((await liveStages(journey.id, p.employee_id, method)).map((r) => r.stage));
      if (done.has(stage)) throw new LocalRuleError('duplicate_attendance', 'Attendance is already recorded for this stage.');
      if (closedByLater(plan, stage, done, policy)) {
        throw new LocalRuleError('stage_missed', 'This attendance closed: a later stage has already been taken.', { stage });
      }
      // A stage the train has already left is gone: it cannot be back-filled, and it no longer holds up the
      // stages after it -- otherwise one attendance missed at the first station would lock the crew out of
      // the whole journey. The server applies the same two rules (services/attendance.create).
      const gone = (s) => stageMissed(journey.journey_date, s, policy, nowMs);
      if (gone(planned)) {
        throw new LocalRuleError('stage_missed',
          `This attendance closed when the train left ${planned.valid_until_name || planned.label}.`, { stage });
      }
      // The train's position locks a stage too (backend services/attendance.passed_stages): once it has passed a
      // station's stretch, that attendance is gone and the next one is open, whatever the timetable says.
      const left = (s) => gone(s) || legOver(journey.journey_date, s, nowMs);
      const leg = currentLeg(plan, new Set([...done, ...plan.filter(left).map((s) => s.stage)]));
      const { passed, ahead } = trainPosition(plan, gps, policy, leg);
      if (passed.has(stage)) {
        throw new LocalRuleError('stage_passed',
          `The train has passed ${planned.valid_until_name || planned.label}; this attendance is closed.`, { stage });
      }
      if (ahead.has(stage)) {
        throw new LocalRuleError('stage_not_reached',
          `The train has not reached ${planned.station_name || planned.label} yet; this attendance opens there.`, { stage });
      }
      const pendingEarlier = plan.filter((s) => s.stage < stage && !done.has(s.stage) && !gone(s) && !passed.has(s.stage)
        && waitsFor(s, stage, plan, policy));
      if (pendingEarlier.length) {
        const previous = pendingEarlier[pendingEarlier.length - 1].stage;
        throw new LocalRuleError('stage_order', `Stage ${previous} must be recorded first.`,
          { recorded_stages: [...done].sort(), pending_stages: pendingEarlier.map((s) => s.stage) });
      }
      const row = {
        id: p.id, journey_id: journey.id, division_id: journey.division_id, employee_id: p.employee_id, stage, ...gps,
        // The station and stage name it was taken at (a legacy stage has no station).
        ...(planned.station_code ? { station_code: planned.station_code, stage_label: planned.label } : {}),
        method, device_timestamp: p.device_timestamp, captured_on: capturedOn, photo_media_id: p.photo_media_id ?? null,
        recorded_by_id: actor?.id ?? null,
        // Written only when they carry something, so an ordinary capture inserts the same columns as before.
        ...(p.group_submission_id ? { group_submission_id: p.group_submission_id } : {}),
        ...(identifiedBy(p) ? { identified_by: identifiedBy(p) } : {}),
        origin: 'local', sync_status: 'pending', created_at: now, updated_at: now,
      };
      return { row, divisionId: journey.division_id, statements: [insertStatement('attendance_records', row)] };
    },

    // Server-confirmed records seen in GET /attendance/journeys/{id}/status. INSERT OR IGNORE keeps
    // this device's own copy; a slot already held locally is left for the sync outcome to decide.
    serverStatements(journey, statusRows, now) {
      const cells = (r) => [...(r.stages ?? []).map((c) => [c, 'face']), ...(r.fingerprint_stages ?? []).map((c) => [c, 'fingerprint'])];
      // A synced record of a listed employee that the server no longer has was deleted there (attendance.delete):
      // drop it here too, so its stage opens on this device as well. Records still waiting to sync are never touched.
      const gone = statusRows.filter((r) => r.employee_id).map((r) => {
        const taken = cells(r).filter(([c]) => c.status === 'taken' && c.attendance_id).map(([c]) => c.attendance_id);
        return {
          sql: `DELETE FROM attendance_records WHERE journey_id = ? AND employee_id = ? AND sync_status = 'synced'${taken.length ? ` AND id NOT IN (${taken.map(() => '?').join(', ')})` : ''}`,
          params: [journey.id, r.employee_id, ...taken],
        };
      });
      return [...gone, ...statusRows.flatMap((r) => cells(r).filter(([c]) => c.status === 'taken' && c.attendance_id).map(([c, method]) => insertStatement('attendance_records', {
        id: c.attendance_id, journey_id: journey.id, division_id: journey.division_id, employee_id: r.employee_id, stage: c.stage,
        method, ...(c.station_code ? { station_code: c.station_code, stage_label: c.label ?? null } : {}),
        origin: 'server', sync_status: 'synced', synced_at: now, created_at: now, updated_at: now,
      }, { orIgnore: true })))];
    },

    async get(id) {
      const [r] = await db.query('SELECT * FROM attendance_records WHERE id = ?', [id]);
      return r ?? null;
    },

    async listForJourney(journeyId) {
      return db.query('SELECT * FROM attendance_records WHERE journey_id = ? ORDER BY employee_id, stage, created_at', [journeyId]);
    },

    // Records in `divisions` (GET /attendance filters), newest first, as attendanceOut().
    async listRecords({ divisions = [], journeyId, employeeId, stage, verificationStatus } = {}) {
      if (!divisions.length) return [];
      const rows = await db.query(
        `SELECT * FROM attendance_records WHERE division_id IN (${placeholders(divisions)})
           AND (? IS NULL OR journey_id = ?) AND (? IS NULL OR employee_id = ?) AND (? IS NULL OR stage = ?)
           AND (? IS NULL OR verification_status = ?)
         ORDER BY COALESCE(device_timestamp, server_timestamp, created_at) DESC, stage DESC`,
        [...divisions, journeyId ?? null, journeyId ?? null, employeeId ?? null, employeeId ?? null, stage ?? null, stage ?? null,
          verificationStatus ?? null, verificationStatus ?? null],
      );
      return rows.map(attendanceOut);
    },

    async pendingForJourney(journeyId) {
      return db.query(
        "SELECT id, employee_id, stage, method FROM attendance_records WHERE journey_id = ? AND sync_status = 'pending'",
        [journeyId],
      );
    },

    // What `missed` has to be judged against: the day the train leaves and the division's grace.
    async missedContext(journeyId) {
      const [row] = await db.query('SELECT journey_date, division_id FROM journeys WHERE id = ?', [journeyId]);
      return { journeyDate: row?.journey_date ?? null, policy: row ? await masters?.getPolicy(row.division_id) : null };
    },

    // Same shape as GET /attendance/journeys/{id}/status, plus 'pending' cells for unsynced records.
    async journeyStatus(journeyId) {
      const [staff, records, [journey], context] = await Promise.all([
        journeys.activeStaff(journeyId),
        db.query(`SELECT id, employee_id, stage, method, sync_status FROM attendance_records WHERE journey_id = ? AND ${LIVE}`, [journeyId]),
        db.query('SELECT attendance_stages FROM journeys WHERE id = ?', [journeyId]),
        this.missedContext(journeyId),
      ]);
      const plan = stagesOf(journey);
      const methods = methodsOf(context.policy);
      return staff.map((s) => {
        const track = (method) => {
          const mine = records.filter((r) => r.employee_id === s.user_id && (r.method ?? 'face') === method);
          const taken = new Map(mine.filter((r) => r.sync_status === 'synced').map((r) => [r.stage, r.id]));
          const pending = new Map(mine.filter((r) => r.sync_status === 'pending').map((r) => [r.stage, r.id]));
          return attendanceCells(plan, taken, pending, context);
        };
        const face = track('face');
        const finger = track('fingerprint');
        return { employee_id: s.user_id, name: s.name, emp_id: s.emp_id, role_id: s.role_id, methods,
          stages: face.stages, fingerprint_stages: finger.stages,
          completed: (!methods.includes('face') || face.completed) && (!methods.includes('fingerprint') || finger.completed) };
      });
    },

    // Adds this device's unsynced records to a server status response. Which stages are missed comes from
    // the server's own cells, not from this device's clock.
    async overlayStatus(journeyId, rows) {
      const pending = await this.pendingForJourney(journeyId);
      if (!pending.length) return rows;
      const { policy } = await this.missedContext(journeyId);
      // Each method's timeline gets its own pending records (face: `stages`, fingerprint: `fingerprint_stages`).
      const overlay = (cells, employeeId, method) => {
        if (!cells?.length) return null;
        const taken = new Map(cells.filter((c) => c.status === 'taken').map((c) => [c.stage, c.attendance_id]));
        const mine = new Map(pending.filter((p) => p.employee_id === employeeId && (p.method ?? 'face') === method && !taken.has(p.stage))
          .map((p) => [p.stage, p.id]));
        const missed = new Set(cells.filter((c) => c.status === 'missed').map((c) => c.stage));
        return mine.size ? attendanceCells(planOf(cells), taken, mine, { missed, policy }) : null;
      };
      return rows.map((r) => {
        const face = overlay(r.stages, r.employee_id, 'face');
        const finger = overlay(r.fingerprint_stages, r.employee_id, 'fingerprint');
        if (!face && !finger) return r;
        return { ...r, ...(face ? { stages: face.stages } : {}), ...(finger ? { fingerprint_stages: finger.stages } : {}), completed: false };
      });
    },

    async countOn(divisionId, date) {
      const [row] = await db.query(
        `SELECT COUNT(*) AS n FROM attendance_records WHERE division_id = ? AND captured_on = ? AND ${LIVE}`,
        [divisionId, date],
      );
      return row.n;
    },
  };
}
