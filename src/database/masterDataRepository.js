// Master data pulled from the server: divisions, operating policies, trains and coaches, question
// banks, inventory items and complaint departments/categories. Reads return the same shapes as the
// FastAPI endpoints so screens can use either source.
import { bool, fromBool, insertStatement, parseJson, placeholders, upsertStatement } from './sqlHelpers.js';

// Backend PolicySettings defaults (app/schemas/policy.py): the strict choice unless a division relaxes it.
export const DEFAULT_POLICY = Object.freeze({
  report_header: null,
  passenger_pnr_required: true,
  passenger_otp_required: true,
  passenger_otp_agree_allowed: false,
  pnr_train_day_mapping: false,
  pnr_coach_match_required: true,
  passenger_feedback_per_coach_day: null,
  railway_feedback_limit_per_journey: 2,
  attendance_photo_required: true,
  attendance_late_grace_days: 1,
  attendance_route_check: 'block',
  attendance_route_tolerance_km: 3,
  attendance_missed_grace_hours: 6,
  attendance_lock_by: 'timetable',
  attendance_return_closes_going: true,
  inspection_photo_required: true,
  complaint_default_sla_hours: 72,
  attendance_face_verification: false,
  face_match_threshold: 0.5,
  // Every PolicySettings field needs its server default here (backend/app/schemas/policy.py): the policy
  // form validates the whole policy, so a field missing from this object makes it unsaveable, and the
  // offline copy of a division's policy falls back on these. tests/unit/masterData.test.js holds the two
  // to the same field list.
  attendance_methods: 'face',
  attendance_fingerprint_verification: false,
  fingerprint_match_score: 40,
  face_liveness_required: false,
  attendance_group_photo: false,
  gps_enforced: true,
  gps_block_app: false,
  gps_max_age_seconds: 120,
  gps_max_accuracy_m: 100,
  gps_timeout_seconds: 20,
  gps_max_speed_kmh: 250,
  vpn_policy: 'block',
  offline_session_hours: 24,
});

const synced = (row, now) => ({ sync_status: 'synced', server_updated_at: row.updated_at ?? null, created_at: now, updated_at: now });

const jsonOrNull = (v) => {
  if (v == null || v === '') return null;
  try { return JSON.parse(v); } catch { return null; }
};

const trainOut = (t, coaches) => ({
  id: t.id, division_id: t.division_id, train_no: t.train_no, name: t.name, linked_train_id: t.linked_train_id,
  duration_days: t.duration_days, operational_days: t.operational_days, start_time: t.start_time, end_time: t.end_time,
  return_start_time: t.return_start_time, return_end_time: t.return_end_time, daywise: fromBool(t.daywise),
  inspection_rounds_per_day: t.inspection_rounds_per_day, inspection_columns: t.inspection_columns ?? null,
  before_inspection_enabled: fromBool(t.before_inspection_enabled),
  after_inspection_enabled: fromBool(t.after_inspection_enabled), is_active: fromBool(t.is_active),
  route_stations: jsonOrNull(t.route_stations), attendance_station_count: t.attendance_station_count ?? null,
  attendance_station_codes: jsonOrNull(t.attendance_station_codes),
  coaches: coaches.map(({ code, classification, position }) => ({ code, classification, position })),
  updated_at: t.server_updated_at ?? t.updated_at,
});

const questionOut = (q) => ({
  id: q.id, position: q.position, text_en: q.text_en, text_hi: q.text_hi, applies_ac: fromBool(q.applies_ac),
  applies_non_ac: fromBool(q.applies_non_ac), applies_gen: fromBool(q.applies_gen), required: fromBool(q.required),
  psi_weight: q.psi_weight, answer_type: q.answer_type ?? 'rating', options: jsonOrNull(q.options),
  remarks_on_not_attended: fromBool(q.remarks_on_not_attended ?? 0), remarks_on_values: jsonOrNull(q.remarks_on_values),
});

export function createMasterDataRepository(db) {
  async function questionsFor(bankIds) {
    if (!bankIds.length) return {};
    const rows = await db.query(
      `SELECT * FROM feedback_questions WHERE is_active = 1 AND bank_id IN (${placeholders(bankIds)}) ORDER BY position`,
      bankIds,
    );
    const out = {};
    for (const q of rows) (out[q.bank_id] ??= []).push(questionOut(q));
    return out;
  }

  async function bankRows(rows) {
    const questions = await questionsFor(rows.map((b) => b.id));
    return rows.map((b) => ({
      id: b.id, division_id: b.division_id, train_id: b.train_id ?? null, audience: b.audience, name: b.name, scale_min: b.scale_min,
      scale_max: b.scale_max, option_labels: jsonOrNull(b.option_labels), option_scores: jsonOrNull(b.option_scores), is_active: fromBool(b.is_active),
      option_emojis: jsonOrNull(b.option_emojis),
      questions: questions[b.id] ?? [],
      updated_at: b.server_updated_at ?? b.updated_at,
    }));
  }

  return {
    // ---- statements for ingestion (run inside the caller's transaction) ----
    divisionStatements(d, now) {
      return [upsertStatement('divisions', {
        id: d.id, code: d.code ?? '', name: d.name, is_active: bool(d.is_active ?? true), is_placeholder: 0, ...synced(d, now),
      })];
    },

    // Referenced before its details are known (e.g. from an authorization snapshot). A later pull fills it in.
    ensureDivisionStatement(id, now) {
      return insertStatement('divisions', {
        id, code: '', name: `Division ${String(id).slice(0, 8)}`, is_placeholder: 1, ...synced({}, now),
      }, { orIgnore: true });
    },

    policyStatements(divisionId, settings, now) {
      return [upsertStatement('operating_policies', { division_id: divisionId, settings: JSON.stringify(settings ?? {}), ...synced({}, now) }, { key: ['division_id'] })];
    },

    trainStatements(t, now) {
      return [
        upsertStatement('trains', {
          id: t.id, division_id: t.division_id, train_no: t.train_no, name: t.name, linked_train_id: t.linked_train_id ?? null,
          duration_days: t.duration_days ?? 1, operational_days: t.operational_days ?? 1, start_time: t.start_time ?? null,
          end_time: t.end_time ?? null, return_start_time: t.return_start_time ?? null, return_end_time: t.return_end_time ?? null,
          daywise: bool(t.daywise), inspection_rounds_per_day: t.inspection_rounds_per_day ?? 1,
          inspection_columns: t.inspection_columns ?? null,
          before_inspection_enabled: bool(t.before_inspection_enabled ?? true), after_inspection_enabled: bool(t.after_inspection_enabled ?? true),
          // A train deleted on the server stays for the journeys that name it, hidden like a placeholder.
          is_active: bool(t.is_active ?? true), is_placeholder: t.deleted_at ? 1 : 0,
          // Station-wise attendance, when the server sends it (servers from before it do not).
          ...('attendance_station_count' in t ? {
            route_stations: t.route_stations ? JSON.stringify(t.route_stations) : null,
            attendance_station_count: t.attendance_station_count ?? null,
            attendance_station_codes: t.attendance_station_codes ? JSON.stringify(t.attendance_station_codes) : null,
          } : {}),
          ...synced(t, now),
        }),
        { sql: 'DELETE FROM train_coaches WHERE train_id = ?', params: [t.id] },
        ...(t.coaches ?? []).map((c, i) => insertStatement('train_coaches', {
          train_id: t.id, code: c.code, classification: c.classification, position: c.position ?? i + 1,
        })),
      ];
    },

    // A journey can reference a train this device has not pulled (e.g. a linked train of another division).
    ensureTrainStatement({ id, division_id, train_no, name }, now) {
      return insertStatement('trains', {
        id, division_id, train_no: train_no ?? '', name: name ?? '', is_placeholder: 1, is_active: 1, ...synced({}, now),
      }, { orIgnore: true });
    },

    // ---- station activities: Train Master configuration (backend 0032; GET /sync/changes train_activities) ----
    // Only for trains this device holds (localStore.ingestChanges filters); the server sends every train of the
    // user's divisions in the same pull.
    trainActivityStatements(c, now) {
      return [
        upsertStatement('train_activities', {
          train_id: c.train_id, activity_type: c.activity_type, enabled: bool(c.enabled), remarks_required: bool(c.remarks_required),
          ...synced(c, now),
        }, { key: ['train_id', 'activity_type'] }),
      ];
    },

    // A station Train Master dropped arrives inactive and is kept so; the server's id is the key.
    trainActivityStationStatements(s, now) {
      return [upsertStatement('train_activity_stations', {
        id: s.id, train_id: s.train_id, activity_type: s.activity_type, station_code: s.station_code, station_name: s.station_name ?? null,
        seq: s.seq, is_active: bool(s.is_active ?? true), ...synced(s, now),
      })];
    },

    // { garbage: { enabled, remarks_required, stations: [{ station_code, seq }] }, watering: ... } for one train.
    async getTrainActivities(trainId) {
      const [configs, stations] = await Promise.all([
        db.query('SELECT * FROM train_activities WHERE train_id = ?', [trainId]),
        db.query('SELECT * FROM train_activity_stations WHERE train_id = ? AND is_active = 1 ORDER BY seq', [trainId]),
      ]);
      return Object.fromEntries(configs.map((c) => [c.activity_type, {
        train_id: trainId, activity_type: c.activity_type, enabled: fromBool(c.enabled), remarks_required: fromBool(c.remarks_required),
        updated_at: c.server_updated_at ?? c.updated_at,
        stations: stations.filter((s) => s.activity_type === c.activity_type)
          .map((s) => ({ station_code: s.station_code, station_name: s.station_name, seq: s.seq, is_active: true })),
      }]));
    },

    // Questions already answered must stay referenceable, so missing ones are deactivated, not deleted.
    bankStatements(b, now) {
      const ids = (b.questions ?? []).map((q) => q.id);
      return [
        upsertStatement('question_banks', {
          id: b.id, division_id: b.division_id ?? null, train_id: b.train_id ?? null, audience: b.audience, name: b.name, scale_min: b.scale_min,
          scale_max: b.scale_max, option_labels: b.option_labels ? JSON.stringify(b.option_labels) : null,
          option_scores: b.option_scores ? JSON.stringify(b.option_scores) : null,
          option_emojis: b.option_emojis ? JSON.stringify(b.option_emojis) : null,
          is_active: bool(b.is_active), ...synced(b, now),
        }),
        {
          sql: `UPDATE feedback_questions SET is_active = 0 WHERE bank_id = ?${ids.length ? ` AND id NOT IN (${placeholders(ids)})` : ''}`,
          params: [b.id, ...ids],
        },
        ...(b.questions ?? []).map((q) => upsertStatement('feedback_questions', {
          id: q.id, bank_id: b.id, position: q.position, text_en: q.text_en, text_hi: q.text_hi ?? null,
          applies_ac: bool(q.applies_ac ?? true), applies_non_ac: bool(q.applies_non_ac ?? true),
          // A server from before General coaches had their own class asked them the Non-AC questions.
          applies_gen: bool(q.applies_gen ?? q.applies_non_ac ?? true), required: bool(q.required ?? true),
          psi_weight: q.psi_weight ?? null, answer_type: q.answer_type ?? 'rating',
          options: q.options?.length ? JSON.stringify(q.options) : null, is_active: 1,
          remarks_on_not_attended: bool(q.remarks_on_not_attended ?? false),
          remarks_on_values: q.remarks_on_values?.length ? JSON.stringify(q.remarks_on_values) : null,
        }, { insertOnly: [] })),
      ];
    },

    itemStatements(i, now) {
      return [upsertStatement('inventory_items', {
        id: i.id, division_id: i.division_id, name: i.name, unit: i.unit, ideal_qty: i.ideal_qty ?? 0, is_active: bool(i.is_active ?? true), ...synced(i, now),
      })];
    },

    departmentStatements(d, now) {
      return [upsertStatement('complaint_departments', {
        id: d.id, division_id: d.division_id, name: d.name, is_active: bool(d.is_active ?? true), ...synced(d, now),
      })];
    },

    categoryStatements(c, now) {
      return [upsertStatement('complaint_categories', {
        id: c.id, division_id: c.division_id, parent_id: c.parent_id ?? null, name: c.name,
        default_department_id: c.default_department_id ?? null, sla_hours: c.sla_hours ?? null, sort_order: c.sort_order ?? 0,
        is_active: bool(c.is_active ?? true), ...synced(c, now),
      })];
    },

    // ---- reads ----
    async listDivisions() {
      const rows = await db.query('SELECT * FROM divisions ORDER BY is_placeholder, name');
      return rows.map((d) => ({ id: d.id, code: d.code, name: d.name, is_active: fromBool(d.is_active), updated_at: d.server_updated_at ?? d.updated_at }));
    },

    // The complete set of face profiles from /sync/changes: replaces what this device held.
    faceProfileStatements(profiles, now) {
      return [
        { sql: 'DELETE FROM face_profiles', params: [] },
        ...profiles.map((f) => insertStatement('face_profiles', {
          user_id: f.user_id, division_id: f.division_id, model: f.model, descriptors: JSON.stringify(f.descriptors),
          updated_at: f.updated_at ?? now,
        })),
      ];
    },

    async getFaceProfile(userId) {
      const [row] = await db.query('SELECT * FROM face_profiles WHERE user_id = ?', [userId]);
      return row ? { ...row, descriptors: parseJson(row.descriptors, []) } : null;
    },

    // The registered faces of a named set of employees, for identifying faces in a group photo. The
    // candidates are passed in rather than read from the division, because the only people a group photo
    // may identify are the ones allocated to this journey and still due the stage: a narrower set is
    // both a safer identification (fewer ways to be confused with someone) and the only one that could
    // honestly be marked present here.
    async faceProfilesFor(userIds) {
      const ids = [...new Set(userIds ?? [])].filter(Boolean);
      if (!ids.length) return [];
      const rows = await db.query(
        `SELECT * FROM face_profiles WHERE user_id IN (${ids.map(() => '?').join(',')})`, ids);
      return rows.map((row) => ({ ...row, descriptors: parseJson(row.descriptors, []) }));
    },

    // The complete set of fingerprint profiles from /sync/changes: replaces what this device held, so a
    // registration removed on the server disappears from the phone at the next pull.
    fingerprintProfileStatements(profiles, now) {
      return [
        { sql: 'DELETE FROM fingerprint_profiles', params: [] },
        ...profiles.map((f) => insertStatement('fingerprint_profiles', {
          user_id: f.user_id, division_id: f.division_id, format: f.format, matcher: f.matcher,
          fingers: JSON.stringify(f.fingers), updated_at: f.updated_at ?? now,
        })),
      ];
    },

    // One profile fetched straight from the server (the employee was registered after this device's last
    // pull). Replaced again in full by the next pull, like every other row of this table.
    async saveFingerprintProfile(f, now = new Date().toISOString()) {
      await db.transaction([
        { sql: 'DELETE FROM fingerprint_profiles WHERE user_id = ?', params: [f.user_id] },
        insertStatement('fingerprint_profiles', {
          user_id: f.user_id, division_id: f.division_id, format: f.format, matcher: f.matcher,
          fingers: JSON.stringify(f.fingers), updated_at: f.updated_at ?? now,
        }),
      ]);
    },

    async getFingerprintProfile(userId) {
      const [row] = await db.query('SELECT * FROM fingerprint_profiles WHERE user_id = ?', [userId]);
      return row ? { ...row, fingers: parseJson(row.fingers, []) } : null;
    },

    async getPolicy(divisionId) {
      const [row] = await db.query('SELECT settings FROM operating_policies WHERE division_id = ?', [divisionId]);
      return { ...DEFAULT_POLICY, ...parseJson(row?.settings, {}) };
    },

    async listTrains({ divisionId, active } = {}) {
      const rows = await db.query(
        `SELECT * FROM trains WHERE is_placeholder = 0 AND (? IS NULL OR division_id = ?) AND (? IS NULL OR is_active = ?)
         ORDER BY train_no`,
        [divisionId ?? null, divisionId ?? null, active == null ? null : bool(active), active == null ? null : bool(active)],
      );
      if (!rows.length) return [];
      const coaches = await db.query(
        `SELECT * FROM train_coaches WHERE train_id IN (${placeholders(rows)}) ORDER BY position`,
        rows.map((t) => t.id),
      );
      return rows.map((t) => trainOut(t, coaches.filter((c) => c.train_id === t.id)));
    },

    async getTrain(id) {
      const [t] = await db.query('SELECT * FROM trains WHERE id = ?', [id]);
      if (!t) return null;
      return trainOut(t, await db.query('SELECT * FROM train_coaches WHERE train_id = ? ORDER BY position', [id]));
    },

    // Backend semantics: with a division, that division's banks; without, the global default banks.
    // One division's banks, the default ones, or (all) every bank stored on this device. A train's own banks
    // (Train Master) only with `trains`, as on the server.
    async listBanks({ divisionId, all = false, trains = false } = {}) {
      const own = trains ? '' : ' AND train_id IS NULL';
      const rows = all ? await db.query(`SELECT * FROM question_banks WHERE 1 = 1${own} ORDER BY audience, name`) : divisionId
        ? await db.query(`SELECT * FROM question_banks WHERE division_id = ?${own} ORDER BY audience, name`, [divisionId])
        : await db.query(`SELECT * FROM question_banks WHERE division_id IS NULL${own} ORDER BY audience, name`);
      return bankRows(rows);
    },

    // The bank asked (backend active_bank): the train's own (the first of trainIds that has one), else the
    // division's, else the global default. Railway officials are asked the passenger questions unless a railway
    // bank is in use: every bank of the audience comes before any passenger bank.
    async activeBank(divisionId, audience, trainIds = []) {
      const trains = [...new Set(trainIds.filter(Boolean))];
      const rank = trains.map((_, i) => `WHEN train_id = ? THEN ${i}`).join(' ');
      const [row] = await db.query(
        `SELECT * FROM question_banks WHERE audience IN (?, 'passenger') AND is_active = 1
           AND (${trains.length ? `train_id IN (${placeholders(trains)}) OR ` : ''}(train_id IS NULL AND (division_id = ? OR division_id IS NULL)))
         ORDER BY audience <> ?, ${trains.length ? `CASE ${rank} ELSE ${trains.length} END, ` : ''}division_id IS NULL LIMIT 1`,
        [audience, ...trains, divisionId, audience, ...trains],
      );
      return row ? (await bankRows([row]))[0] : null;
    },

    async getQuestion(id) {
      const [q] = await db.query('SELECT * FROM feedback_questions WHERE id = ?', [id]);
      return q ? { ...questionOut(q), bank_id: q.bank_id, is_active: fromBool(q.is_active) } : null;
    },

    async listItems({ divisionId, active } = {}) {
      const rows = await db.query(
        `SELECT * FROM inventory_items WHERE (? IS NULL OR division_id = ?) AND (? IS NULL OR is_active = ?) ORDER BY name`,
        [divisionId ?? null, divisionId ?? null, active == null ? null : bool(active), active == null ? null : bool(active)],
      );
      return rows.map((i) => ({
        id: i.id, division_id: i.division_id, name: i.name, unit: i.unit, ideal_qty: i.ideal_qty, is_active: fromBool(i.is_active),
        updated_at: i.server_updated_at ?? i.updated_at,
      }));
    },

    async getItem(id) {
      const [i] = await db.query('SELECT * FROM inventory_items WHERE id = ?', [id]);
      return i ? { ...i, is_active: fromBool(i.is_active) } : null;
    },

    async listDepartments(divisionId) {
      const rows = await db.query('SELECT * FROM complaint_departments WHERE division_id = ? ORDER BY name', [divisionId]);
      return rows.map((d) => ({ id: d.id, division_id: d.division_id, name: d.name, is_active: fromBool(d.is_active) }));
    },

    async listCategories(divisionId) {
      const rows = await db.query('SELECT * FROM complaint_categories WHERE division_id = ? ORDER BY sort_order, name', [divisionId]);
      return rows.map((c) => ({
        id: c.id, division_id: c.division_id, parent_id: c.parent_id, name: c.name, default_department_id: c.default_department_id,
        sla_hours: c.sla_hours, sort_order: c.sort_order, is_active: fromBool(c.is_active),
      }));
    },

    async getCategory(id) {
      const [c] = await db.query('SELECT * FROM complaint_categories WHERE id = ?', [id]);
      return c ? { ...c, is_active: fromBool(c.is_active) } : null;
    },
  };
}
