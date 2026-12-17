// CP-11 reports calculated from the records stored on this device, in the response shapes of the FastAPI
// report endpoints (backend app/services/reports.py; the formulas below mirror it line for line).
//
// These figures are only as complete as the device's data: records captured on other devices appear only
// after they are synchronized here. The Reports screen says so whenever it shows a local calculation.
//
// Scope, as on the server: divisions where the user holds the report's right (narrowed to division_id). Records
// rejected by the server are excluded, and on a shared device another user's unsynced records are never
// counted (they exist only on this device, under that user's ownership).
import { ApiError } from './apiClient.js';
import { daysBetween, istDate } from '../utils/businessDate.js';
import { gridColumns } from '../utils/inspectionRounds.js';

const LIVE = "sync_status NOT IN ('rejected', 'conflict')";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const round = (v, n) => (v == null ? null : Math.round(v * 10 ** n) / 10 ** n);
const marks = (n) => Array.from({ length: n }, () => '?').join(', ');

// Backend _range: ascending and at most one year.
export function checkRange(from, to) {
  if (!DATE_RE.test(from ?? '') || !DATE_RE.test(to ?? '')) throw new ApiError(422, 'validation_error', 'date_from and date_to are required (YYYY-MM-DD).');
  const span = daysBetween(from, to);
  if (span < 0 || span > 366) throw new ApiError(422, 'business_rule', 'Date range must be ascending and at most one year');
}

// IST business date of a record's timestamp (server_timestamp once synced, else the device time).
const dateOf = (r, ...fields) => {
  const v = fields.map((f) => r[f]).find(Boolean);
  try {
    return v ? istDate(v) : null;
  } catch {
    return null;
  }
};
const inRange = (d, from, to) => d != null && d >= from && d <= to;

export function createLocalReports(db) {
  // Only synced records, or unsynced ones owned by the signed-in user.
  // `ownerCol` may be table-qualified ('a.recorded_by_id'); sync_status takes the same qualifier.
  const visible = (ownerCol) => {
    const alias = ownerCol.includes('.') ? `${ownerCol.split('.')[0]}.` : '';
    return `(${alias}sync_status = 'synced' OR ${ownerCol} = ?)`;
  };

  // Backend _train_scope: a train filter keeps the journeys the train runs outbound or as the return (linked) train.
  // null without a train (nothing is filtered).
  const trainJourneys = async (trainId) => (trainId
    ? new Set((await db.query('SELECT id FROM journeys WHERE train_id = ? OR linked_train_id = ?', [trainId, trainId])).map((j) => j.id))
    : null);
  const ofTrain = (only, journeyId) => !only || only.has(journeyId);

  async function attendance({ divisions, userId, from, to, groupBy = 'employee', trainId }) {
    const only = await trainJourneys(trainId);
    if (groupBy !== 'employee' && groupBy !== 'journey') throw new ApiError(422, 'business_rule', 'group_by must be employee or journey');
    const rows = await db.query(
      `SELECT a.*, u.name AS emp_name, u.emp_id, j.train_no, j.journey_date
       FROM attendance_records a LEFT JOIN user_profiles u ON u.id = a.employee_id JOIN journeys j ON j.id = a.journey_id
       WHERE a.division_id IN (${marks(divisions.length)}) AND a.${LIVE} AND ${visible('a.recorded_by_id')}`,
      [...divisions, userId],
    );
    const groups = new Map();
    for (const r of rows) {
      // Server-ingested slots may lack device_timestamp; captured_on is the IST date of the capture.
      if (!inRange(r.captured_on ?? dateOf(r, 'device_timestamp', 'server_timestamp'), from, to) || !ofTrain(only, r.journey_id)) continue;
      const key = groupBy === 'employee' ? r.employee_id : r.journey_id;
      if (!groups.has(key)) {
        groups.set(key, {
          key_id: key,
          label: groupBy === 'employee' ? `${r.emp_name ?? 'Unknown'} (${r.emp_id ?? '—'})` : `${r.train_no} / ${r.journey_date}`,
          sort: groupBy === 'employee' ? [r.emp_name ?? '', r.emp_id ?? ''] : [r.journey_date, r.train_no],
          journeys: new Set(), records: 0, stages: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }, verified: 0, rejected: 0,
        });
      }
      const g = groups.get(key);
      g.journeys.add(r.journey_id);
      g.records += 1;
      g.stages[r.stage] += 1;
      if (r.verification_status === 'verified') g.verified += 1;
      if (r.verification_status === 'rejected') g.rejected += 1;
    }
    return [...groups.values()]
      .sort((a, b) => a.sort[0].localeCompare(b.sort[0]) || a.sort[1].localeCompare(b.sort[1]))
      .map(({ sort, journeys, ...g }) => ({ ...g, journeys: journeys.size }));
  }

  // A journey picked in the Journey filter, whatever its dates (backend _journeys_in with a journey).
  const journeyOnly = (divisions, journeyId) => db.query(
    `SELECT * FROM journeys WHERE id = ? AND division_id IN (${marks(divisions.length)}) AND status != 'cancelled'`,
    [journeyId, ...divisions],
  );

  // Journeys of the divisions that overlap the period (backend _journeys_in), excluding cancelled ones.
  const journeysIn = (divisions, from, to, { cancelled = false } = {}) => db.query(
    `SELECT * FROM journeys WHERE division_id IN (${marks(divisions.length)}) AND journey_date <= ? AND end_date >= ?
     ${cancelled ? '' : "AND status != 'cancelled'"} ORDER BY journey_date, train_no`,
    [...divisions, to, from],
  );

  async function inspections({ divisions, userId, from, to, coachWise = false, trainId, journeyId }) {
    const only = await trainJourneys(trainId);
    const journeys = (journeyId ? await journeyOnly(divisions, journeyId) : await journeysIn(divisions, from, to)).filter((j) => ofTrain(only, j.id));
    if (!journeys.length) return [];
    const ids = journeys.map((j) => j.id);
    const [coaches, done] = await Promise.all([
      db.query(`SELECT journey_id, code, position FROM journey_coaches WHERE journey_id IN (${marks(ids.length)}) ORDER BY position`, ids),
      db.query(
        `SELECT journey_id, coach_code, COUNT(*) AS done, SUM(verification_status = 'verified') AS verified,
                SUM(verification_status = 'rejected') AS rejected
         FROM inspection_records WHERE journey_id IN (${marks(ids.length)}) AND ${LIVE} AND ${visible('inspector_id')}
         GROUP BY journey_id, coach_code`,
        [...ids, userId],
      ),
    ]);
    const doneOf = new Map(done.map((d) => [`${d.journey_id}:${d.coach_code}`, d]));
    const out = [];
    for (const j of journeys) {
      const required = gridColumns(j) * j.inspection_rounds_per_day * (Number(!!j.before_inspection_enabled) + Number(!!j.after_inspection_enabled));
      const rows = coaches.filter((c) => c.journey_id === j.id).map((c) => {
        const d = doneOf.get(`${j.id}:${c.code}`);
        return { coach_code: c.code, required, done: d?.done ?? 0, verified: d?.verified ?? 0, rejected: d?.rejected ?? 0 };
      });
      const base = { journey_id: j.id, train_no: j.train_no, journey_date: j.journey_date };
      if (coachWise) {
        for (const r of rows) out.push({ ...base, ...r, completion_pct: r.required ? round((100 * r.done) / r.required, 2) : null });
      } else if (rows.length) {
        const sum = (k) => rows.reduce((n, r) => n + r[k], 0);
        const req = sum('required');
        out.push({ ...base, coach_code: null, required: req, done: sum('done'), completion_pct: req ? round((100 * sum('done')) / req, 2) : null, verified: sum('verified'), rejected: sum('rejected') });
      }
    }
    return out;
  }

  const FEEDBACK = {
    passenger: { table: 'passenger_feedback', ratings: 'passenger_feedback_ratings', owner: 'collected_by_id' },
    railway: { table: 'railway_feedback', ratings: 'railway_feedback_ratings', owner: 'submitted_by_id' },
  };

  const banksUsed = async (divisions, audience) => db.query(
    `SELECT DISTINCT bank_id FROM ${FEEDBACK[audience].table} WHERE bank_id IS NOT NULL AND division_id IN (${marks(divisions.length)})`, divisions,
  );

  // Backend _bank_for: the bank given, else the single bank used in these divisions; with several, the current
  // one (active first, a division's own before the default, then the newest).
  async function bankFor(divisions, audience, bankId) {
    if (bankId) {
      const [bank] = await db.query('SELECT * FROM question_banks WHERE id = ?', [bankId]);
      if (!bank || bank.audience !== audience || (bank.division_id && !divisions.includes(bank.division_id))) {
        throw new ApiError(422, 'business_rule', 'Question bank not available');
      }
      return bank;
    }
    const used = await banksUsed(divisions, audience);
    if (!used.length) return null;
    const [bank] = await db.query(
      `SELECT * FROM question_banks WHERE id IN (${marks(used.length)})
       ORDER BY is_active DESC, division_id IS NULL, created_at DESC LIMIT 1`, used.map((u) => u.bank_id),
    );
    return bank ?? null;
  }

  // Backend _psi_banks: PSI may mix banks, each bank's feedback scored with its own questions and weights.
  async function psiBanks(divisions, bankId) {
    const banks = bankId ? [await bankFor(divisions, 'passenger', bankId)]
      : await (async () => {
        const used = await banksUsed(divisions, 'passenger');
        return used.length ? db.query(`SELECT * FROM question_banks WHERE id IN (${marks(used.length)})`, used.map((u) => u.bank_id)) : [];
      })();
    const out = new Map();
    for (const bank of banks.filter(Boolean)) {
      const questions = (await questionsOf(bank.id)).filter((q) => (q.answer_type ?? 'rating') === 'rating');
      out.set(bank.id, { bank, questions, ...psiWeights(questions) });
    }
    return out;
  }

  // Backend _psi_mixed: per-bank PSIs combined, each weighted by its number of forms.
  function psiMixed(parts) {
    const scored = parts.filter(([psi, n]) => psi != null && n);
    const total = scored.reduce((s, [, n]) => s + n, 0);
    return total ? scored.reduce((s, [psi, n]) => s + psi * n, 0) / total : null;
  }

  const questionsOf = (bankId) => db.query('SELECT * FROM feedback_questions WHERE bank_id = ? ORDER BY position', [bankId]);

  async function feedbackRows(audience, divisions, userId, journeyId, trainId) {
    const { table, owner } = FEEDBACK[audience];
    const only = await trainJourneys(trainId);
    return (await db.query(
      `SELECT * FROM ${table} WHERE division_id IN (${marks(divisions.length)}) AND ${LIVE} AND ${visible(owner)}
       ${journeyId ? 'AND journey_id = ?' : ''}`,
      [...divisions, userId, ...(journeyId ? [journeyId] : [])],
    )).filter((r) => ofTrain(only, r.journey_id));
  }

  // Backend reports.rating_value: a rating as reports count it, the bank's face score (0-1) put back on its scale.
  // Scores are taken relative to the best face, so the best answer always counts 100% in PSI.
  function ratingValueSql(bank) {
    let scores = bank?.option_scores;
    if (typeof scores === 'string') { try { scores = JSON.parse(scores); } catch { scores = null; } }
    if (!Array.isArray(scores) || !scores.length || !scores.every((x) => Number.isFinite(Number(x)))) return 'value';
    const top = Math.max(...scores.map(Number));
    if (!(top > 0)) return 'value';
    const span = bank.scale_max - bank.scale_min;
    const when = scores.map((s, i) => `WHEN ${bank.scale_min + i} THEN ${bank.scale_min + (Number(s) / top) * span}`).join(' ');
    return `CASE value ${when} ELSE value END`;
  }

  async function ratingStats(audience, ids, bank) {
    if (!ids.length) return new Map();
    const rows = await db.query(
      `SELECT question_id, COUNT(*) AS n, AVG(${ratingValueSql(bank)}) AS avg FROM ${FEEDBACK[audience].ratings}
       WHERE feedback_id IN (${marks(ids.length)}) GROUP BY question_id`, ids,
    );
    return new Map(rows.map((r) => [r.question_id, r]));
  }

  async function feedback({ audience, divisions, userId, from, to, journeyId, bankId, trainId }) {
    if (!FEEDBACK[audience]) throw new ApiError(422, 'validation_error', 'audience must be passenger or railway');
    const bank = await bankFor(divisions, audience, bankId);
    const rows = (await feedbackRows(audience, divisions, userId, journeyId, trainId))
      .filter((r) => inRange(dateOf(r, 'server_timestamp', 'device_timestamp', 'created_at'), from, to));
    const byStatus = {};
    const byClass = {};
    let counted;
    if (audience === 'passenger') {
      for (const r of rows) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
      counted = rows.filter((r) => r.status === 'completed');
      for (const r of counted) if (r.coach_class) byClass[r.coach_class] = (byClass[r.coach_class] ?? 0) + 1;
    } else {
      // Server verification state where this device has received it (backend keys: submitted / verified /
      // rejected). Records not yet on the server count as not_synced; synced records whose status was
      // never received as status_unknown. Counted like the server: everything except rejected.
      for (const r of rows) {
        const k = r.sync_status !== 'synced' ? 'not_synced' : r.verification_status ?? 'status_unknown';
        byStatus[k] = (byStatus[k] ?? 0) + 1;
      }
      counted = rows.filter((r) => r.verification_status !== 'rejected');
    }
    const questions = [];
    if (bank) {
      const stats = await ratingStats(audience, counted.filter((r) => r.bank_id === bank.id).map((r) => r.id), bank);
      for (const q of await questionsOf(bank.id)) {
        const s = stats.get(q.id);
        // Choice, checkbox and text answers have no average (backend feedback_report).
        const average = s && (q.answer_type ?? 'rating') === 'rating' ? round(s.avg, 3) : null;
        questions.push({ question_id: q.id, position: q.position, text_en: q.text_en, responses: s?.n ?? 0, average });
      }
    }
    return {
      audience, bank_id: bank?.id ?? null, scale_min: bank?.scale_min ?? null, scale_max: bank?.scale_max ?? null,
      total: rows.length, by_status: byStatus, by_coach_class: byClass, questions,
    };
  }

  // Backend _psi_weights: the bank's weights when every question has one ('configured'), else 1 each ('equal').
  function psiWeights(questions) {
    const configured = questions.length && questions.every((q) => q.psi_weight != null);
    return { weighting: configured ? 'configured' : 'equal', weight: new Map(questions.map((q) => [q.id, configured ? Number(q.psi_weight) : 1])) };
  }

  // Backend _psi: sum(w * (avg - min) / (max - min)) / sum(w) * 100 over the questions answered.
  function psiScore(weight, averages, bank) {
    const span = bank.scale_max - bank.scale_min;
    const rated = averages.filter((p) => weight.has(p.question_id) && p.avg != null);
    const w = rated.reduce((n, p) => n + weight.get(p.question_id), 0);
    if (!w || !span) return null;
    return (rated.reduce((n, p) => n + (weight.get(p.question_id) * (p.avg - bank.scale_min)) / span, 0) / w) * 100;
  }

  async function psiFeedback(divisions, userId, from, to, bankId, trainId, journeyId) {
    const bank = await bankFor(divisions, 'passenger', bankId);
    if (!bank) return {};
    // Only rating questions count towards PSI (backend _psi_weights).
    const questions = (await questionsOf(bank.id)).filter((q) => (q.answer_type ?? 'rating') === 'rating');
    // A journey picked: all its feedback, whatever the date (backend _period).
    const done = (await feedbackRows('passenger', divisions, userId, journeyId ?? null, trainId))
      .filter((f) => f.bank_id === bank.id && f.status === 'completed' && (journeyId || inRange(f.feedback_date, from, to)));
    return { bank, questions, done };
  }

  // Backend psi_report, per journey, completed feedback only; each form scored with its own bank.
  async function psi({ divisions, userId, from, to, bankId, trainId, journeyId }) {
    const banks = await psiBanks(divisions, bankId);
    if (!banks.size) return [];
    const done = (await feedbackRows('passenger', divisions, userId, journeyId ?? null, trainId))
      .filter((f) => banks.has(f.bank_id) && f.status === 'completed' && (journeyId || inRange(f.feedback_date, from, to)));
    const byJourney = new Map(); // journey -> bank -> feedback ids
    for (const f of done) {
      const perBank = byJourney.get(f.journey_id) ?? new Map();
      perBank.set(f.bank_id, [...(perBank.get(f.bank_id) ?? []), f.id]);
      byJourney.set(f.journey_id, perBank);
    }
    const out = [];
    for (const [journeyId, perBank] of byJourney) {
      const parts = [];
      let responses = 0;
      for (const [bid, ids] of perBank) {
        responses += ids.length;
        const { bank, weight } = banks.get(bid);
        const per = await db.query(
          `SELECT question_id, AVG(${ratingValueSql(bank)}) AS avg FROM passenger_feedback_ratings WHERE feedback_id IN (${marks(ids.length)}) GROUP BY question_id`, ids,
        );
        parts.push([psiScore(weight, per, bank), ids.length]);
      }
      const score = psiMixed(parts);
      if (score == null) continue;
      const [j] = await db.query('SELECT train_no, journey_date FROM journeys WHERE id = ?', [journeyId]);
      out.push({ journey_id: journeyId, train_no: j?.train_no ?? null, journey_date: j?.journey_date ?? null, responses, psi: round(score, 2) });
    }
    return out.sort((a, b) => String(a.journey_date).localeCompare(String(b.journey_date)) || String(a.train_no).localeCompare(String(b.train_no)));
  }

  // Backend psi_questions_report: the period's PSI question by question; contributions add up to psi.
  async function psiQuestions({ divisions, userId, from, to, bankId, trainId, journeyId }) {
    const { bank, questions, done } = await psiFeedback(divisions, userId, from, to, bankId, trainId, journeyId);
    if (!bank || !questions.length) return null;
    const { weight, weighting } = psiWeights(questions);
    const stats = await ratingStats('passenger', done.map((f) => f.id), bank);
    const span = bank.scale_max - bank.scale_min;
    const answered = [...stats.keys()].filter((id) => weight.has(id)).reduce((n, id) => n + weight.get(id), 0);
    const rows = questions.map((q) => {
      const s = stats.get(q.id);
      const score = s && span ? ((s.avg - bank.scale_min) / span) * 100 : null;
      const share = score != null && answered ? weight.get(q.id) / answered : null;
      return {
        question_id: q.id, position: q.position, text_en: q.text_en, weight: weight.get(q.id), responses: s?.n ?? 0,
        average: s ? round(s.avg, 3) : null, score: round(score, 2), weight_share: share == null ? null : round(share * 100, 2),
        contribution: share == null ? null : round(share * score, 2), points_lost: share == null ? null : round(share * (100 - score), 2),
      };
    });
    return {
      bank_id: bank.id, scale_min: bank.scale_min, scale_max: bank.scale_max, weighting, responses: done.length,
      psi: round(psiScore(weight, [...stats.values()], bank), 2), questions: rows,
    };
  }

  async function complaints({ divisions, userId, from, to, nowIso, trainId, journeyId }) {
    const only = await trainJourneys(trainId);
    const rows = (await db.query(
      `SELECT c.*, k.name AS category_name FROM complaints c JOIN complaint_categories k ON k.id = c.category_id
       WHERE c.division_id IN (${marks(divisions.length)}) AND c.${LIVE} AND ${visible('c.created_by_id')}`,
      [...divisions, userId],
    )).filter((c) => (journeyId ? c.journey_id === journeyId : inRange(dateOf(c, 'server_timestamp', 'device_timestamp', 'created_at'), from, to))
      && ofTrain(only, c.journey_id));
    const byStatus = {};
    const cats = new Map();
    let overdue = 0;
    const hours = [];
    for (const c of rows) {
      byStatus[c.status] = (byStatus[c.status] ?? 0) + 1;
      const open = c.status !== 'completed';
      if (open && c.due_at && c.due_at < nowIso) overdue += 1;
      const k = cats.get(c.category_id) ?? { category_id: c.category_id, category: c.category_name, total: 0, open: 0 };
      k.total += 1;
      if (open) k.open += 1;
      cats.set(c.category_id, k);
      if (c.closed_at && c.server_timestamp) hours.push((Date.parse(c.closed_at) - Date.parse(c.server_timestamp)) / 3_600_000);
    }
    return {
      total: rows.length, by_status: byStatus, overdue, by_category: [...cats.values()].sort((a, b) => b.total - a.total),
      avg_resolution_hours: hours.length ? round(hours.reduce((a, b) => a + b, 0) / hours.length, 2) : null,
    };
  }

  async function inventory({ divisions, userId, from, to, trainId }) {
    const only = await trainJourneys(trainId);
    const journeys = (await journeysIn(divisions, from, to, { cancelled: true })).filter((j) => ofTrain(only, j.id));
    if (!journeys.length) return [];
    const ids = journeys.map((j) => j.id);
    const rows = await db.query(
      `SELECT t.item_id, i.name AS item_name, i.unit,
              SUM(CASE t.txn_type WHEN 'issue' THEN t.quantity ELSE 0 END) AS issued,
              SUM(CASE t.txn_type WHEN 'return' THEN t.quantity ELSE 0 END) AS returned,
              COUNT(DISTINCT t.journey_id) AS journeys
       FROM inventory_transactions t JOIN inventory_items i ON i.id = t.item_id
       WHERE t.journey_id IN (${marks(ids.length)}) AND t.${LIVE} AND (t.sync_status = 'synced' OR t.recorded_by_id = ?)
       GROUP BY t.item_id, i.name, i.unit ORDER BY i.name`,
      [...ids, userId],
    );
    return rows.map((r) => ({ ...r, issued: Number(r.issued), returned: Number(r.returned), consumed: Number(r.issued) - Number(r.returned) }));
  }

  // GET /reports/inventory-sheet from this device (backend detail_reports.inventory_sheet): per journey and coach,
  // each item issued and returned, and the staff who took or handed back stock. Every coach is listed, zeros included.
  async function inventorySheet({ divisions, userId, from, to, trainId, journeyId }) {
    const only = await trainJourneys(trainId);
    const journeys = journeyId
      ? await db.query(`SELECT * FROM journeys WHERE id = ? AND division_id IN (${marks(divisions.length)})`, [journeyId, ...divisions])
      : (await journeysIn(divisions, from, to)).filter((j) => ofTrain(only, j.id));
    const ids = journeys.map((j) => j.id);
    const [coaches, txns, items, train] = await Promise.all([
      ids.length ? db.query(`SELECT journey_id, code FROM journey_coaches WHERE journey_id IN (${marks(ids.length)}) ORDER BY position`, ids) : [],
      ids.length ? db.query(
        `SELECT t.journey_id, t.coach_code, t.item_id, t.txn_type, t.quantity, u.name, u.emp_id
         FROM inventory_transactions t LEFT JOIN user_profiles u ON u.id = t.recipient_id
         WHERE t.journey_id IN (${marks(ids.length)}) AND t.${LIVE} AND (t.sync_status = 'synced' OR t.recorded_by_id = ?)
         ORDER BY t.created_at`, [...ids, userId],
      ) : [],
      db.query(`SELECT id, name, unit, is_active FROM inventory_items WHERE division_id IN (${marks(divisions.length)}) ORDER BY created_at, name`, divisions),
      trainId ? db.query('SELECT id, train_no, name FROM trains WHERE id = ?', [trainId]).then((r) => r[0] ?? null) : null,
    ]);
    const key = (jid, code) => `${jid}|${code ?? ''}`;
    const moved = new Map();
    const used = new Set();
    for (const t of txns) {
      const k = key(t.journey_id, t.coach_code);
      const m = moved.get(k) ?? { coach_code: t.coach_code ?? null, issued: {}, returned: {}, staff: [] };
      const side = t.txn_type === 'issue' ? 'issued' : 'returned';
      m[side][t.item_id] = (m[side][t.item_id] ?? 0) + Number(t.quantity);
      const who = t.name ? (t.emp_id ? `${t.name} (${t.emp_id})` : t.name) : null;
      if (who && !m.staff.includes(who)) m.staff.push(who);
      moved.set(k, m);
      used.add(t.item_id);
    }
    return {
      train: train ? { id: train.id, train_no: train.train_no, name: train.name } : null,
      items: items.filter((i) => i.is_active || used.has(i.id)).map((i) => ({ item_id: i.id, name: i.name, unit: i.unit })),
      journeys: journeys.map((j) => {
        const codes = coaches.filter((c) => c.journey_id === j.id).map((c) => c.code);
        const extra = [...moved.values()].filter((m) => moved.get(key(j.id, m.coach_code)) === m && !codes.includes(m.coach_code))
          .map((m) => m.coach_code).sort((a, b) => (a == null) - (b == null) || String(a).localeCompare(String(b)));
        return {
          journey_id: j.id, journey_date: j.journey_date, end_date: j.end_date,
          train: [j.train_no, j.linked_train_no].filter(Boolean).join(' - '), train_name: j.train_name, days: j.duration_days,
          coaches: [...codes, ...extra].map((code) => {
            const m = moved.get(key(j.id, code));
            return { coach_code: code, staff: m?.staff ?? [], issued: m?.issued ?? {}, returned: m?.returned ?? {} };
          }),
        };
      }),
    };
  }

  // GET /reports/station-activities from this device (backend station_activities.report): one row per journey
  // station task, done or pending, with its records' counts, capturers and times, and whether any record lacked a
  // location fix or was flagged. Only synced records, and this user's own unsynced ones, count.
  async function stationActivities({ divisions, activity, userId, train_id: trainId, journey_id: journeyId, date_from: from,
    date_to: to, status, station_code: stationCode, location_flagged: flagged, page: pageNo, page_size: pageSize }, repo) {
    const { tasks, records, photos, names } = await repo.reportRows({ divisions, activity });
    const shown = (r) => r.sync_status === 'synced' || r.created_by_id === userId;
    const byTask = new Map();
    for (const r of records.filter(shown)) {
      if (!byTask.has(r.task_id)) byTask.set(r.task_id, []);
      byTask.get(r.task_id).push(r);
    }
    const isFlagged = (r) => r.location_status !== 'ok' || (r.risk_flags && r.risk_flags !== '[]');
    const wantFlag = flagged == null ? null : flagged === true || flagged === 'true';
    const code = stationCode ? String(stationCode).trim().toUpperCase() : null;
    const rows = tasks
      .filter((t) => t.is_active === 1 || byTask.has(t.id))
      .filter((t) => (!trainId || t.journey_train_id === trainId || t.linked_train_id === trainId) && (!journeyId || t.journey_id === journeyId)
        && (!from || t.journey_date >= from) && (!to || t.journey_date <= to) && (!code || t.station_code === code))
      .map((t) => {
        const recs = byTask.get(t.id) ?? [];
        const times = recs.map((r) => r.server_timestamp).filter(Boolean).sort();
        return {
          task_id: t.id, journey_id: t.journey_id, division_id: t.division_id, journey_date: t.journey_date, train_no: t.train_no,
          direction: t.direction, station_code: t.station_code, station_name: t.station_name, seq: t.seq, planned_date: t.planned_date,
          is_active: t.is_active === 1, is_emergency: t.is_emergency === 1, status: recs.length ? 'done' : 'pending', record_count: recs.length,
          photo_count: photos.filter((p) => recs.some((r) => r.id === p.record_id)).length,
          photos: recs.flatMap((r) => photos.filter((p) => p.record_id === r.id).sort((a, b) => a.position - b.position)
            .map((p) => ({ media_id: p.media_id, at: r.device_timestamp }))),
          captured_by: [...new Set(recs.map((r) => names[r.created_by_id] ?? ''))],
          first_captured_at: recs[0]?.device_timestamp ?? null, last_captured_at: recs.at(-1)?.device_timestamp ?? null,
          last_received_at: times.at(-1) ?? null, location_flagged: recs.some(isFlagged),
          location_statuses: [...new Set(recs.map((r) => r.location_status))],
          far_from_station: recs.some((r) => String(r.risk_flags ?? '').includes('far_from_station')),
          pending_sync: recs.some((r) => r.sync_status !== 'synced'),
        };
      })
      .filter((r) => (!status || r.status === status) && (wantFlag === null || r.location_flagged === wantFlag))
      .sort((a, b) => b.journey_date.localeCompare(a.journey_date) || a.journey_id.localeCompare(b.journey_id) || a.seq - b.seq);
    const size = Math.max(1, Math.min(Number(pageSize) || 50, 200));
    const n = Math.max(1, Number(pageNo) || 1);
    return { items: rows.slice((n - 1) * size, n * size), total: rows.length, page: n, page_size: size };
  }

  return { attendance, inspections, feedback, psi, psiQuestions, complaints, inventory, inventorySheet, stationActivities };
}
