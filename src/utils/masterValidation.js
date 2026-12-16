// Client-side checks for master-data forms, mirroring the backend Pydantic schemas so mistakes are shown
// before submitting. The server validates again and remains the authority.
// Each validator returns { field: message } for invalid fields; an empty object means valid.
import { isNotAttended } from './answers.js';

const len = (v) => String(v ?? '').trim().length;
const between = (n, lo, hi) => Number.isFinite(n) && n >= lo && n <= hi;
const isInt = (n) => Number.isInteger(n);

const rated = (f) => (f.questions ?? []).some((q) => (q.answer_type ?? 'rating') === 'rating');

// schemas/feedback.py QuestionBankCreate + QuestionIn
export function validateBank(f) {
  const e = {};
  if (len(f.name) < 3 || len(f.name) > 100) e.name = 'Name must be 3–100 characters.';
  if (f.audience !== 'passenger' && f.audience !== 'railway') e.audience = 'Choose passenger or railway.';
  const opts = (f.option_labels ?? []).map((o) => (o ?? '').trim());
  // The rating faces are only checked when a question is answered with them.
  if (!rated(f)) { /* not used */ } else if (opts.length < 2 || opts.length > 10) e.option_labels = 'Give 2–10 answer options.';
  else if (opts.some((o) => o.length < 1 || o.length > 100)) e.option_labels = 'Each answer option needs 1–100 characters.';
  else if (new Set(opts.map((o) => o.toLowerCase())).size !== opts.length) e.option_labels = 'Answer options must all be different.';
  // Face scores: all blank (evenly spaced) or one 0-1 number per face.
  const scores = (f.option_scores ?? []).slice(0, opts.length).map((s) => String(s ?? '').trim());
  if (rated(f) && scores.some((s) => s !== '')) {
    if (scores.length < opts.length || scores.some((s) => s === '' || !between(Number(s), 0, 1))) {
      e.option_scores = 'Give every face a score from 0 to 1, or leave all scores blank.';
    }
  }
  if (rated(f) && (f.option_emojis ?? []).some((x) => String(x ?? '').trim().length > 16)) e.option_emojis = 'Each emoji can be at most 16 characters.';
  const qs = f.questions ?? [];
  if (qs.length < 1 || qs.length > 20) e.questions = 'A bank needs 1–20 questions.';
  qs.forEach((q, i) => {
    const n = i + 1;
    if (len(q.text_en) < 3 || len(q.text_en) > 500) e[`q${i}.text_en`] = `Question ${n}: English text must be 3–500 characters.`;
    if (len(q.text_hi) > 500) e[`q${i}.text_hi`] = `Question ${n}: Hindi text must be at most 500 characters.`;
    if (!q.applies_ac && !q.applies_non_ac && !(q.applies_gen ?? q.applies_non_ac)) {
      e[`q${i}.applies`] = `Question ${n}: must apply to AC, Non-AC or General coaches.`;
    }
    if (['choice', 'checkbox'].includes(q.answer_type)) {
      const o = (q.options ?? []).map((x) => (x ?? '').trim());
      if (o.length < 2 || o.length > 10) e[`q${i}.options`] = `Question ${n}: give 2–10 options.`;
      else if (o.some((x) => x.length < 1 || x.length > 100)) e[`q${i}.options`] = `Question ${n}: each option needs 1–100 characters.`;
      else if (new Set(o.map((x) => x.toLowerCase())).size !== o.length) e[`q${i}.options`] = `Question ${n}: options must all be different.`;
    }
    if ((q.answer_type ?? 'rating') === 'rating' && q.psi_weight !== '' && q.psi_weight != null && !(Number(q.psi_weight) > 0 && Number(q.psi_weight) <= 100)) {
      e[`q${i}.psi_weight`] = `Question ${n}: PSI weight must be more than 0 and at most 100.`;
    }
  });
  return e;
}

// Which answers open a question's remarks box. Only a rating question asks for remarks. The form keeps the faces
// picked as remarks_on_values (1-based, worst first); a form from before them may still carry remarks_on_not_attended.
// remarks_on_not_attended is sent too, set when the Not attended face is among those picked, for older devices.
function remarksPayload(f, q) {
  if ((q.answer_type ?? 'rating') !== 'rating' || !rated(f)) return { remarks_on_not_attended: false, remarks_on_values: null };
  const n = f.option_labels.length;
  const picked = new Set((q.remarks_on_values ?? []).map(Number).filter((v) => Number.isInteger(v) && v >= 1 && v <= n));
  if (q.remarks_on_not_attended) f.option_labels.forEach((o, i) => { if (isNotAttended(o)) picked.add(i + 1); });
  const values = [...picked].sort((a, b) => a - b);
  return {
    remarks_on_not_attended: values.some((v) => isNotAttended(f.option_labels[v - 1])),
    remarks_on_values: values.length ? values : null,
  };
}

// Request body for POST /feedback/question-banks.
export function bankPayload(f, divisionId) {
  return {
    division_id: divisionId ?? null, audience: f.audience, name: f.name.trim(),
    // Faces the bank has no rating question for are not checked (validateBank); send the standard ones then.
    option_labels: rated(f) ? f.option_labels.map((o) => o.trim()) : ['Poor', 'Average', 'Good', 'Very Good', 'Excellent'],
    // What each face is worth in reports; null (all blank) = evenly spaced.
    option_scores: rated(f) && (f.option_scores ?? []).some((s) => String(s ?? '').trim() !== '')
      ? f.option_labels.map((_, i) => Number(f.option_scores[i])) : null,
    // An emoji per face ('' = the drawn face); null when none is set.
    option_emojis: rated(f) && (f.option_emojis ?? []).some((x) => String(x ?? '').trim() !== '')
      ? f.option_labels.map((_, i) => String(f.option_emojis[i] ?? '').trim()) : null,
    questions: f.questions.map((q) => ({
      ...(q.id ? { id: q.id } : {}), // editing: the question kept (with its answers)
      text_en: q.text_en.trim(), text_hi: q.text_hi?.trim() || null, applies_ac: !!q.applies_ac, applies_non_ac: !!q.applies_non_ac,
      applies_gen: !!(q.applies_gen ?? q.applies_non_ac), required: !!q.required, answer_type: q.answer_type ?? 'rating',
      options: ['choice', 'checkbox'].includes(q.answer_type) ? q.options.map((o) => o.trim()) : null,
      psi_weight: (q.answer_type ?? 'rating') !== 'rating' || q.psi_weight === '' || q.psi_weight == null ? null : Number(q.psi_weight),
      ...remarksPayload(f, q),
    })),
  };
}

// schemas/complaints.py DepartmentIn / DepartmentUpdate
export function validateDepartment(f) {
  return len(f.name) < 2 || len(f.name) > 100 ? { name: 'Name must be 2–100 characters.' } : {};
}

// schemas/complaints.py CategoryIn / CategoryUpdate
export function validateCategory(f) {
  const e = {};
  if (len(f.name) < 2 || len(f.name) > 100) e.name = 'Name must be 2–100 characters.';
  if (f.sla_hours !== '' && f.sla_hours != null && !(isInt(Number(f.sla_hours)) && between(Number(f.sla_hours), 1, 24 * 60))) {
    e.sla_hours = 'SLA must be a whole number of hours, 1–1440.';
  }
  if (!isInt(Number(f.sort_order))) e.sort_order = 'Display order must be a whole number.';
  return e;
}

// models/inventory.py Unit; schemas/inventory.py ItemIn / ItemUpdate
export const UNITS = [
  { value: 'nos', label: 'Numbers (nos)' }, { value: 'ltr', label: 'Litres (ltr)' },
  { value: 'ml', label: 'Millilitres (ml)' }, { value: 'kg', label: 'Kilograms (kg)' },
];

export function validateItem(f, { creating }) {
  const e = {};
  if (len(f.name) < 2 || len(f.name) > 100) e.name = 'Name must be 2–100 characters.';
  if (creating && !UNITS.some((u) => u.value === f.unit)) e.unit = 'Choose a unit.';
  if (!between(Number(f.ideal_qty), 0, 1_000_000) || f.ideal_qty === '') e.ideal_qty = 'Ideal quantity must be 0–1,000,000.';
  return e;
}

// schemas/policy.py PolicySettings: every setting, with its type and allowed range.
export const POLICY_FIELDS = [
  { key: 'passenger_pnr_required', type: 'bool', label: 'Passenger PNR required', group: 'Passenger feedback' },
  { key: 'passenger_otp_required', type: 'bool', label: 'Passenger OTP verification required', group: 'Passenger feedback' },
  { key: 'passenger_otp_agree_allowed', type: 'bool', label: 'Allow "Agree without OTP"', hint: 'The staff member may tick that the passenger agrees without the SMS code and type any code instead. The code is kept on the record as a temporary OTP and is not checked.', group: 'Passenger feedback' },
  { key: 'pnr_train_day_mapping', type: 'bool', label: 'PNR train must match journey half (main train first half, linked train second half)', group: 'Passenger feedback' },
  { key: 'pnr_coach_match_required', type: 'bool', label: 'PNR coach must match the feedback coach', group: 'Passenger feedback' },
  { key: 'passenger_feedback_per_coach_day', type: 'int', min: 1, max: 100, nullable: true, label: 'Passenger feedback limit per coach per day', hint: 'Leave empty for no limit', group: 'Passenger feedback' },
  { key: 'railway_feedback_limit_per_journey', type: 'int', min: 0, max: 50, label: 'Railway feedback limit per journey', group: 'Railway feedback' },
  { key: 'attendance_methods', type: 'enum', options: [{ value: 'face', label: 'Face only (camera)' }, { value: 'fingerprint', label: 'Fingerprint only (scanner)' }, { value: 'both', label: 'Face and fingerprint' }], label: 'Attendance is marked by', hint: 'With both, every stage is marked twice -- once by face and once by fingerprint -- and each keeps its own order. Fingerprint needs the Android app with the scanner.', group: 'Attendance and inspection' },
  { key: 'attendance_photo_required', type: 'bool', label: 'Attendance photo required', group: 'Attendance and inspection' },
  { key: 'attendance_late_grace_days', type: 'int', min: 0, max: 7, label: 'Late attendance grace (days after journey end)', group: 'Attendance and inspection' },
  { key: 'attendance_lock_by', type: 'enum', options: [{ value: 'timetable', label: 'Timetable (and the train position)' }, { value: 'position', label: 'Train position only (no time limit)' }], label: 'Attendance stations open and lock by', hint: 'Train position: a station opens when the phone reaches it, stays locked until then, and locks once the train has passed it; the clock never marks it missed. Needs the route check on.', group: 'Attendance and inspection' },
  { key: 'attendance_return_closes_going', type: 'bool', label: 'Return train closes the outward stations (Destination)', hint: 'On: once the return train leaves, or a return station is marked, an outward station not marked (the Destination) is missed. Off: the outward and return stations are judged apart -- the Destination stays open until its own time and grace run out, and the return stations do not wait for it. Turn off for a train whose timetable changed so the return leaves early.', group: 'Attendance and inspection' },
  { key: 'attendance_missed_grace_hours', type: 'int', min: 0, max: 48, label: 'Hours after a stage closes before the attendance counts as missed', hint: '0-48 - 6 by default; a missed stage locks and the next one opens, so a late train does not lock its staff out', group: 'Attendance and inspection' },
  { key: 'attendance_route_check', type: 'enum', options: [{ value: 'flag', label: 'Record it for review' }, { value: 'block', label: 'Refuse the attendance' }, { value: 'off', label: 'Do not check' }], label: 'Attendance taken away from its stretch of route (station to valid-until station)', group: 'Attendance and inspection' },
  { key: 'attendance_route_tolerance_km', type: 'float', min: 0.2, max: 25, label: 'How far from the route an attendance may be taken (km)', hint: '0.2–25 · 3 by default. With Block, also decides when the train has passed a station: once the phone is on a later station\'s stretch and this far off its own, that attendance locks. Use 0.3–0.5 for stations close together (a metro).', group: 'Attendance and inspection' },
  { key: 'inspection_photo_required', type: 'bool', label: 'Inspection photo required', group: 'Attendance and inspection' },
  { key: 'complaint_default_sla_hours', type: 'int', min: 1, max: 1440, label: 'Default complaint SLA (hours)', group: 'Complaints' },
  { key: 'attendance_face_verification', type: 'bool', label: 'Face verification for attendance (blocks attendance when the face does not match)', group: 'Face verification' },
  { key: 'face_match_threshold', type: 'float', min: 0.3, max: 0.7, label: 'Face match strictness (lower is stricter)', hint: '0.3–0.7 · recommended 0.5', group: 'Face verification' },
  { key: 'attendance_fingerprint_verification', type: 'bool', label: 'Older setting: with face only, also accept a fingerprint instead of the face', hint: 'Use "Attendance is marked by" above instead; this only matters for face-only divisions.', group: 'Fingerprint verification' },
  { key: 'fingerprint_match_score', type: 'int', min: 30, max: 100, label: 'Fingerprint match score (lower accepts weaker matches)', hint: '30–100 · recommended 40. This is the percentage of the print that must match; below 40 other people start to pass.', group: 'Fingerprint verification' },
  { key: 'face_liveness_required', type: 'bool', label: 'Ask for a head turn as well as the blink', hint: 'A blink is always required before the face is matched, so a photo cannot be used. The head turn adds a few seconds and also defeats a recorded video.', group: 'Face verification' },
  { key: 'attendance_group_photo', type: 'bool', label: 'Mark a whole crew present from one automatic camera photo', hint: 'The supervisor points the camera at the crew and the app takes the photo, recognises who is in it and marks them present, with nothing to press. It is the quickest route and the weakest proof: faces come from a single frame, so none has been watched blinking, and a photograph of a face cannot be ruled out the way the per-person live check rules it out. Only the journey supervisor or a reviewer can use it, and anyone the app cannot place confidently is left to be marked individually.', group: 'Face verification' },
  // Location. These decide when a record may be made at all, so they are the division's to set rather
  // than something only a deploy can change: 100 m is right in the open and impossible indoors.
  { key: 'gps_enforced', type: 'bool', label: 'Require a verified location for attendance, inspections and feedback', group: 'Location' },
  { key: 'gps_max_accuracy_m', type: 'int', min: 5, max: 5000, label: 'Worst location accuracy accepted (metres)', hint: '5–5000 · 100 outdoors; raise it for indoor or depot use', group: 'Location' },
  { key: 'gps_max_age_seconds', type: 'int', min: 10, max: 3600, label: 'Oldest location fix accepted (seconds)', hint: '10–3600 · 120 by default', group: 'Location' },
  { key: 'gps_timeout_seconds', type: 'int', min: 5, max: 120, label: 'How long to wait for a fix (seconds)', hint: '5–120 · 20 by default', group: 'Location' },
  { key: 'gps_max_speed_kmh', type: 'int', min: 50, max: 1000, label: 'Speed above which consecutive fixes are flagged (km/h)', hint: '50–1000 · trains run below 160', group: 'Location' },
  { key: 'gps_block_app', type: 'bool', label: 'Keep the whole app shut until there is a usable fix (off: only the records that need location wait)', group: 'Location' },
  { key: 'vpn_policy', type: 'enum', options: [{ value: 'off', label: 'Ignore' }, { value: 'warn', label: 'Record it' }, { value: 'block', label: 'Refuse the record' }], label: 'When a VPN or proxy is detected', group: 'Device security' },
  { key: 'offline_session_hours', type: 'int', min: 1, max: 24, label: 'How long a device may work offline after its last online check (hours)', hint: '1–24', group: 'Device security' },
];

export function validatePolicy(f) {
  const e = {};
  for (const field of POLICY_FIELDS) {
    const v = f[field.key];
    if (field.type === 'bool') {
      if (typeof v !== 'boolean') e[field.key] = `${field.label}: choose yes or no.`;
    } else if (field.type === 'enum') {
      if (!field.options.some((o) => o.value === v)) e[field.key] = `${field.label}: choose one of the listed options.`;
    } else if (v === null || v === '' || v === undefined) {
      if (!field.nullable) e[field.key] = `${field.label} is required.`;
    } else if (field.type === 'float') {
      if (!between(Number(v), field.min, field.max)) e[field.key] = `${field.label} must be a number ${field.min}–${field.max}.`;
    } else if (!isInt(Number(v)) || !between(Number(v), field.min, field.max)) {
      e[field.key] = `${field.label} must be a whole number ${field.min}–${field.max}.`;
    }
  }
  return e;
}

// Request body for PUT /divisions/{id}/policy: exactly the PolicySettings fields (the schema forbids extras).
export function policyPayload(f) {
  // The report header is edited on its own Master Data screen (ReportHeader.jsx) but saved with the
  // policy, so a policy save must carry it along rather than clear it.
  return Object.fromEntries([['report_header', f.report_header?.trim() || null], ...POLICY_FIELDS.map((field) => {
    const v = f[field.key];
    if (field.type === 'bool') return [field.key, !!v];
    if (field.type === 'enum') return [field.key, v];
    return [field.key, v === '' || v == null ? null : Number(v)];
  })]);
}
