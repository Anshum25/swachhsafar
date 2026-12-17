// CP-03: master-data administration â€” validation, permissions, online-only writes through the local-first
// API, local cache updates from confirmed server responses, and offline reads with division isolation.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/services/apiClient.js';
import { createLocalApi } from '../../src/services/localApi.js';
import { createLocalFirstApi } from '../../src/services/localFirstApi.js';
import { canManageMaster } from '../../src/services/authorization.js';
import { createMemoryDb } from '../helpers/memoryDb.js';
import { createLocalStore } from '../../src/services/localStore.js';
import {
  POLICY_FIELDS, bankPayload, policyPayload, validateBank, validateCategory, validateDepartment, validateItem, validatePolicy,
} from '../../src/utils/masterValidation.js';
import { FIELD_PERMS, IDS, NOW, actorFor, attendancePayload, seededStore, uid } from '../helpers/operationalFixtures.js';
import { answerProblem, answerText, answersPayload } from '../../src/utils/answers.js';

const ADMIN_PERMS = [...FIELD_PERMS, 'questions.manage', 'complaints.masters.manage', 'inventory.items.manage', 'policies.manage'];
const me = (perms, divisions = [IDS.division], roleId = 2) => ({
  user: { id: IDS.supervisor, role_id: roleId }, divisions: Object.fromEntries(divisions.map((d) => [d, perms])),
});

// A fake FastAPI for the master endpoints, with the backend's permission rules.
function fakeServer(session) {
  const calls = [];
  const allowed = (perm, division) => session.me.divisions[division]?.includes(perm);
  const deny = () => { throw new ApiError(403, 'permission_denied', 'Missing permission'); };
  const handlers = {
    'POST /complaints/categories': (b) => (allowed('complaints.masters.manage', b.division_id) ? { id: uid(800), parent_id: null, sort_order: 0, sla_hours: null, default_department_id: null, is_active: true, ...b } : deny()),
    'PATCH /complaints/departments/': (b, id) => ({ id, division_id: IDS.division, name: 'Mechanical (C&W)', is_active: true, ...b }),
    'POST /inventory/items': (b) => (b.name.length < 2 ? (() => { throw new ApiError(422, 'validation_error', 'name: too short'); })() : { id: uid(801), is_active: true, updated_at: '2026-11-04T06:00:00Z', ...b }),
    'PUT /divisions/': (b) => b,
    'POST /feedback/question-banks': (b) => ({ id: uid(802), is_active: false, updated_at: '2026-11-04T06:00:00Z', ...b, questions: b.questions.map((q, i) => ({ id: uid(810 + i), position: i + 1, ...q })) }),
    'POST /feedback/question-banks/': (b, id) => ({ ...session.created, id, is_active: true }),
  };
  const call = async (method, path, body) => {
    calls.push([method, path, body]);
    if (session.down) throw new ApiError(0, 'network_error', 'Cannot reach the Swachh Safar server.');
    const key = Object.keys(handlers).find((k) => `${method} ${path}` === k) ?? Object.keys(handlers).find((k) => k.endsWith('/') && `${method} ${path}`.startsWith(k));
    if (!key) throw new ApiError(404, 'endpoint_unavailable', 'nope');
    const id = path.split('/').filter(Boolean)[2];
    const out = handlers[key](body ?? {}, id);
    if (key === 'POST /feedback/question-banks') session.created = out;
    return structuredClone(out);
  };
  return {
    calls,
    get: (p) => call('GET', p),
    post: (p, b) => call('POST', p, b),
    patch: (p, b) => call('PATCH', p, b),
    put: (p, b) => call('PUT', p, b),
    del: (p) => call('DELETE', p),
  };
}

async function setup({ perms = ADMIN_PERMS, online = true } = {}) {
  const seeded = await seededStore();
  const session = { me: me(perms), online, down: false };
  const remote = fakeServer(session);
  const ctx = () => ({ userId: session.me.user.id, permissions: session.me.divisions });
  const api = createLocalFirstApi({
    remote, local: createLocalApi({ store: seeded.store, getContext: ctx }), store: seeded.store, isOnline: () => session.online, getContext: ctx, logger: null,
  });
  return { ...seeded, session, remote, api };
}

describe('master-data form validation (mirrors the Pydantic schemas)', () => {
  const q = (extra = {}) => ({ text_en: 'Toilet cleanliness', text_hi: '', applies_ac: true, applies_non_ac: true, required: true, psi_weight: '', ...extra });

  it('validates question banks and builds the create payload', () => {
    const five = ['Poor', 'Average', 'Good', 'Very Good', 'Excellent'];
    expect(validateBank({ name: 'Passenger 2026', audience: 'passenger', option_labels: five, questions: [q()] })).toEqual({});
    const bad = validateBank({ name: 'P', audience: 'x', option_labels: ['Only'], questions: [q({ text_en: 'ok', applies_ac: false, applies_non_ac: false, psi_weight: '150' })] });
    expect(Object.keys(bad).sort()).toEqual(['audience', 'name', 'option_labels', 'q0.applies', 'q0.psi_weight', 'q0.text_en']);
    expect(validateBank({ name: 'Bank', audience: 'railway', option_labels: ['Good', ' good '], questions: [q()] }).option_labels).toBeDefined();
    expect(validateBank({ name: 'Bank', audience: 'railway', option_labels: ['Good', ''], questions: [q()] }).option_labels).toBeDefined();
    expect(validateBank({ name: 'Bank', audience: 'railway', option_labels: five, questions: [] }).questions).toBeDefined();
    expect(validateBank({ name: 'Bank', audience: 'railway', option_labels: five, questions: Array.from({ length: 21 }, () => q()) }).questions).toBeDefined();
    expect(bankPayload({ name: ' Bank ', audience: 'railway', option_labels: [' Bad', 'Fine '], questions: [q({ text_hi: ' ', psi_weight: '25' })] }, IDS.division)).toEqual({
      division_id: IDS.division, audience: 'railway', name: 'Bank', option_labels: ['Bad', 'Fine'], option_scores: null, option_emojis: null,
      questions: [{ text_en: 'Toilet cleanliness', text_hi: null, applies_ac: true, applies_non_ac: true, applies_gen: true, required: true, answer_type: 'rating', options: null, psi_weight: 25, remarks_on_not_attended: false, remarks_on_values: null }],
    });
  });

  it('sends an emoji per rating face, blank for a drawn face, or none at all', () => {
    const five = ['Poor', 'Average', 'Good', 'Very Good', 'Excellent'];
    const f = (option_emojis) => ({ name: 'Bank', audience: 'passenger', option_labels: five, option_emojis, questions: [q()] });
    expect(bankPayload(f(['😞', ' 😕 ', '', '🙂', '😄'])).option_emojis).toEqual(['😞', '😕', '', '🙂', '😄']);
    expect(bankPayload(f(['', '', '', '', ''])).option_emojis).toBeNull();
    expect(bankPayload(f(undefined)).option_emojis).toBeNull();
    expect(validateBank(f(['x'.repeat(17), '', '', '', ''])).option_emojis).toBeDefined();
  });

  it('validates Google-Form style question types: choice and checkbox options, no PSI weight outside ratings', () => {
    const q = (over = {}) => ({ text_en: 'What was cleaned?', text_hi: '', applies_ac: true, applies_non_ac: true, required: true, psi_weight: '', ...over });
    const five = ['Poor', 'Average', 'Good', 'Very Good', 'Excellent'];
    expect(validateBank({ name: 'Bank', audience: 'passenger', option_labels: five, questions: [q({ answer_type: 'choice', options: ['Once', 'Twice'] })] })).toEqual({});
    expect(validateBank({ name: 'Bank', audience: 'passenger', option_labels: five, questions: [q({ answer_type: 'checkbox', options: ['Toilet'] })] })['q0.options']).toBeDefined();
    expect(validateBank({ name: 'Bank', audience: 'passenger', option_labels: five, questions: [q({ answer_type: 'choice', options: ['A', ' a'] })] })['q0.options']).toBeDefined();
    // Rating faces are only checked when a rating question uses them; a text question ignores its PSI weight.
    expect(validateBank({ name: 'Bank', audience: 'passenger', option_labels: [''], questions: [q({ answer_type: 'text', psi_weight: '500' })] })).toEqual({});
    const body = bankPayload({ name: 'Bank', audience: 'passenger', option_labels: [''], questions: [
      q({ answer_type: 'checkbox', options: [' Toilet', 'Floor '], psi_weight: '5' }), q({ answer_type: 'text', options: ['x'] })] }, null);
    expect(body.option_labels).toEqual(five);
    expect(body.questions.map(({ answer_type, options, psi_weight }) => ({ answer_type, options, psi_weight }))).toEqual([
      { answer_type: 'checkbox', options: ['Toilet', 'Floor'], psi_weight: null }, { answer_type: 'text', options: null, psi_weight: null }]);
  });

  it('takes a 0-1 score per rating face, or none at all', () => {
    const base = { name: 'Bank', audience: 'passenger', option_labels: ['Poor', 'Good', 'Excellent'], questions: [q()] };
    expect(validateBank({ ...base, option_scores: ['0.2', '0.6', '1'] })).toEqual({});
    expect(validateBank({ ...base, option_scores: ['', '', ''] })).toEqual({});
    expect(validateBank({ ...base, option_scores: ['0.2', '', '1'] }).option_scores).toBeDefined();
    expect(validateBank({ ...base, option_scores: ['0.2', '0.6', '1.5'] }).option_scores).toBeDefined();
    expect(bankPayload({ ...base, option_scores: ['0.2', '0.6', '1'] }, IDS.division).option_scores).toEqual([0.2, 0.6, 1]);
    expect(bankPayload({ ...base, option_scores: ['', '', ''] }, IDS.division).option_scores).toBeNull();
  });

  it('turns form answers into the request and shows stored answers by question type', () => {
    expect(answersPayload({ a: 4, b: [3, 1], c: '  clean ', d: [], e: '  ', f: undefined })).toEqual([
      { question_id: 'a', value: 4 }, { question_id: 'b', choices: [1, 3] }, { question_id: 'c', text: 'clean' }]);
    const bank = { scale_min: 1, scale_max: 5, option_labels: ['Poor', 'Average', 'Good', 'Very Good', 'Excellent'] };
    const choice = { answer_type: 'choice', options: ['Once', 'Twice'] };
    const boxes = { answer_type: 'checkbox', options: ['Toilet', 'Floor', 'Basin'] };
    expect(answerText({ value: 5 }, bank, { answer_type: 'rating' })).toBe('Excellent');
    expect(answerText({ value: 2 }, bank, choice)).toBe('Twice');
    expect(answerText({ choices: [1, 3] }, bank, boxes)).toBe('Toilet, Basin');
    expect(answerText({ value: null, text: 'Very clean' }, bank, { answer_type: 'text' })).toBe('Very clean');
    expect(answerProblem(bank, choice, { value: 3 })).toMatch(/one of the 2/);
    expect(answerProblem(bank, boxes, { choices: [2] })).toBeNull();
    expect(answerProblem(bank, { answer_type: 'text' }, { text: ' ' })).toMatch(/Write/);
  });

  it('validates departments, categories and items', () => {
    expect(validateDepartment({ name: 'C' })).toHaveProperty('name');
    expect(validateDepartment({ name: 'C&W' })).toEqual({});
    expect(validateCategory({ name: 'Water', sla_hours: '', sort_order: 0 })).toEqual({});
    expect(validateCategory({ name: 'Water', sla_hours: '2000', sort_order: 'x' })).toEqual({ sla_hours: expect.any(String), sort_order: expect.any(String) });
    expect(validateItem({ name: 'Phenyl', unit: 'ltr', ideal_qty: 5 }, { creating: true })).toEqual({});
    expect(validateItem({ name: 'Phenyl', unit: 'litre', ideal_qty: -1 }, { creating: true })).toEqual({ unit: expect.any(String), ideal_qty: expect.any(String) });
    expect(validateItem({ name: 'Phenyl', unit: 'litre', ideal_qty: 1 }, { creating: false })).toEqual({}); // unit fixed after creation
  });

  it('validates policies and sends exactly the PolicySettings fields', () => {
    const good = { passenger_pnr_required: true, passenger_otp_required: false, passenger_otp_agree_allowed: false, pnr_train_day_mapping: false, pnr_coach_match_required: true,
      passenger_feedback_per_coach_day: '', railway_feedback_limit_per_journey: '2', attendance_photo_required: true, attendance_late_grace_days: 1,
      inspection_photo_required: true, complaint_default_sla_hours: 72, attendance_face_verification: false, face_match_threshold: '0.5',
      attendance_methods: 'both', attendance_fingerprint_verification: false, fingerprint_match_score: '40', face_liveness_required: true,
      attendance_group_photo: false, attendance_route_check: 'flag', attendance_route_tolerance_km: '3',
      attendance_missed_grace_hours: '6', attendance_lock_by: 'position', attendance_return_closes_going: false,
      gps_enforced: true, gps_block_app: false, gps_max_accuracy_m: '100', gps_max_age_seconds: '120',
      gps_timeout_seconds: '20', gps_max_speed_kmh: '250', vpn_policy: 'block', offline_session_hours: '24',
      stray: 'x' };
    expect(validatePolicy(good)).toEqual({});
    expect(Object.keys(validatePolicy({ ...good, attendance_late_grace_days: 9, complaint_default_sla_hours: '', railway_feedback_limit_per_journey: 1.5 })).sort())
      .toEqual(['attendance_late_grace_days', 'complaint_default_sla_hours', 'railway_feedback_limit_per_journey']);
    // Face match strictness is a decimal within 0.3â€“0.7.
    expect(validatePolicy({ ...good, face_match_threshold: '0.45' })).toEqual({});
    expect(Object.keys(validatePolicy({ ...good, face_match_threshold: '0.9' }))).toEqual(['face_match_threshold']);
    const body = policyPayload(good);
    expect(Object.keys(body).sort()).toEqual(['report_header', ...POLICY_FIELDS.map((f) => f.key)].sort());
    expect(policyPayload({ ...good, report_header: '  ABC Pvt Ltd  ' }).report_header).toBe('ABC Pvt Ltd');
    // The fingerprint score is a whole number inside the range the server's schema allows, and is sent
    // as one: a division that cannot tune it here can only have it changed by a code deploy.
    expect(validatePolicy({ ...good, fingerprint_match_score: '30' })).toEqual({});
    expect(Object.keys(validatePolicy({ ...good, fingerprint_match_score: '29' }))).toEqual(['fingerprint_match_score']);
    expect(Object.keys(validatePolicy({ ...good, fingerprint_match_score: '40.5' }))).toEqual(['fingerprint_match_score']);
    // vpn_policy is one of three words, not a number: it has to survive policyPayload as the word.
    expect(validatePolicy({ ...good, vpn_policy: 'warn' })).toEqual({});
    expect(Object.keys(validatePolicy({ ...good, vpn_policy: 'sometimes' }))).toEqual(['vpn_policy']);
    expect(body).toMatchObject({ passenger_feedback_per_coach_day: null, railway_feedback_limit_per_journey: 2, face_match_threshold: 0.5,
      attendance_face_verification: false, attendance_fingerprint_verification: false, fingerprint_match_score: 40,
      face_liveness_required: true, gps_block_app: false, gps_max_accuracy_m: 100, vpn_policy: 'block' });
  });

  // Nine settings the server had always accepted had no entry here, so no administrator could reach
  // them: fingerprint verification could not be switched on, the live face check could not be demanded,
  // and the location accuracy that decides whether a record may be made at all could only be changed by
  // a deploy. A setting the screen does not offer is a setting nobody has.
  it('offers every setting the server has', () => {
    const schema = readFileSync(new URL('../../backend/app/schemas/policy.py', import.meta.url), 'utf8');
    const body = schema.slice(schema.indexOf('class PolicySettings'));
    const served = [...body.matchAll(/^ {4}([a-z_0-9]+):/gm)].map((m) => m[1]);
    expect(served.length).toBeGreaterThan(20);
    // report_header has its own screen (Master Data > Report header) and is not on the policy form.
    expect(served.filter((k) => k !== 'report_header' && !POLICY_FIELDS.some((f) => f.key === k))).toEqual([]);
    expect(POLICY_FIELDS.filter((f) => !served.includes(f.key))).toEqual([]);
  });
});

describe('master-data permissions', () => {
  it('requires the area permission in the record division', () => {
    const admin = me(ADMIN_PERMS);
    const readOnly = me(FIELD_PERMS);
    for (const area of ['questionBanks', 'complaintMasters', 'inventoryItems', 'policies']) {
      expect(canManageMaster(admin, area, IDS.division), area).toBe(true);
      expect(canManageMaster(readOnly, area, IDS.division), area).toBe(false);
      expect(canManageMaster(admin, area, IDS.otherDivision), area).toBe(false);
    }
    const onlyItems = me([...FIELD_PERMS, 'inventory.items.manage']);
    expect(canManageMaster(onlyItems, 'inventoryItems', IDS.division)).toBe(true);
    expect(canManageMaster(onlyItems, 'complaintMasters', IDS.division)).toBe(false);
    expect(canManageMaster(null, 'policies', IDS.division)).toBe(false);
  });

  it('lets only a Super Admin manage the default (all-division) question banks', () => {
    expect(canManageMaster(me(ADMIN_PERMS), 'questionBanks', null)).toBe(false);
    expect(canManageMaster(me(ADMIN_PERMS, [IDS.division], 1), 'questionBanks', null)).toBe(true);
    expect(canManageMaster(me(ADMIN_PERMS, [IDS.division], 1), 'policies', null)).toBe(false);
  });
});

describe('master-data writes (online only) and the local cache', () => {
  it('stores the server-confirmed category, department and item, readable offline afterwards', async () => {
    const { api, session, store } = await setup();
    await api.post('/complaints/categories', { division_id: IDS.division, name: 'Pest control', sort_order: 3 });
    await api.patch(`/complaints/departments/${IDS.department}`, { is_active: false });
    await api.post('/inventory/items', { division_id: IDS.division, name: 'Garbage bags', unit: 'nos', ideal_qty: 50 });
    session.online = false;
    const cats = await api.getWithSource('/complaints/categories', { division_id: IDS.division });
    expect(cats.source).toBe('local');
    expect(cats.data.map((c) => c.name)).toContain('Pest control');
    expect((await api.get('/complaints/departments', { division_id: IDS.division }))[0]).toMatchObject({ id: IDS.department, is_active: false });
    expect((await api.get('/inventory/items', { division_id: IDS.division })).map((i) => [i.name, i.unit])).toContainEqual(['Garbage bags', 'nos']);
    expect((await store.masters.getItem(uid(801))).ideal_qty).toBe(50);
  });

  it('stores a saved policy and serves it offline; PolicySettings drive local capture rules', async () => {
    const { api, session, store } = await setup();
    const before = await api.get(`/divisions/${IDS.division}/policy`).catch(() => null);
    expect(before).toBeNull(); // the fake server has no GET: falls back only when unreachable
    const settings = { ...(await store.masters.getPolicy(IDS.division)), attendance_photo_required: false, complaint_default_sla_hours: 24 };
    await api.put(`/divisions/${IDS.division}/policy`, settings);
    session.online = false;
    expect(await api.getWithSource(`/divisions/${IDS.division}/policy`)).toMatchObject({ source: 'local', data: { attendance_photo_required: false, complaint_default_sla_hours: 24 } });
    // The cached policy is what offline capture validates against.
    await store.capture({ ...attendancePayload({ photo_media_id: null }), actor: actorFor(IDS.supervisor) });
  });

  it('saves a new question bank version and, on activation, retires the previous active bank of that scope', async () => {
    const { api, session, store } = await setup();
    const created = await api.post('/feedback/question-banks', {
      division_id: IDS.division, audience: 'passenger', name: 'Passenger v2', scale_min: 1, scale_max: 10,
      questions: [{ text_en: 'Overall cleanliness', text_hi: null, applies_ac: true, applies_non_ac: true, required: true, psi_weight: null }],
    });
    expect((await store.masters.activeBank(IDS.division, 'passenger')).id).toBe(IDS.passengerBank); // inactive until activated
    await api.post(`/feedback/question-banks/${created.id}/activate`);
    session.online = false;
    const banks = await api.get('/feedback/question-banks', { division_id: IDS.division });
    expect(banks.map((b) => [b.name, b.is_active]).sort()).toEqual([['Passenger v2', true], ['passenger bank', false]]);
    // Division-specific question selection for feedback now uses the new bank; railway is untouched.
    const qs = await api.get('/feedback/questions', { journey_id: IDS.journey, coach_code: 'B1' });
    expect(qs.map((q) => q.text_en)).toEqual(['Overall cleanliness']);
    expect((await store.masters.activeBank(IDS.division, 'railway')).id).toBe(IDS.railwayBank);
  });

  it('refuses writes offline with a clear error and writes nothing locally or to the outbox', async () => {
    const { api, db, remote, session } = await setup({ online: false });
    for (const [method, path, body] of [
      ['post', '/complaints/categories', { division_id: IDS.division, name: 'Pest control' }],
      ['patch', `/complaints/departments/${IDS.department}`, { is_active: false }],
      ['post', '/inventory/items', { division_id: IDS.division, name: 'Bags', unit: 'nos', ideal_qty: 1 }],
      ['put', `/divisions/${IDS.division}/policy`, {}],
      ['post', '/feedback/question-banks', {}],
    ]) {
      await expect(api[method](path, body)).rejects.toMatchObject({ status: 0, code: 'offline_action', message: expect.stringMatching(/needs a connection/) });
    }
    expect(remote.calls).toEqual([]);
    expect(await db.query('SELECT * FROM sync_outbox')).toEqual([]);
    expect((await db.query("SELECT COUNT(*) AS n FROM complaint_categories WHERE name = 'Pest control'"))[0].n).toBe(0);
    session.online = true;
    session.down = true; // "online" but unreachable: same honest failure
    await expect(api.post('/inventory/items', { division_id: IDS.division, name: 'Bags', unit: 'nos', ideal_qty: 1 })).rejects.toMatchObject({ code: 'offline_action' });
  });

  it('shows server validation and permission errors and keeps the cache unchanged', async () => {
    const { api, db, session } = await setup();
    await expect(api.post('/inventory/items', { division_id: IDS.division, name: 'x', unit: 'nos', ideal_qty: 1 })).rejects.toMatchObject({ status: 422, message: 'name: too short' });
    session.me = me(FIELD_PERMS); // read-only user bypassing the hidden buttons
    await expect(api.post('/complaints/categories', { division_id: IDS.division, name: 'Pest control' })).rejects.toMatchObject({ status: 403 });
    expect((await db.query('SELECT COUNT(*) AS n FROM inventory_items'))[0].n).toBe(1);
    expect((await db.query("SELECT COUNT(*) AS n FROM complaint_categories WHERE name = 'Pest control'"))[0].n).toBe(0);
  });

  it('never touches pending operational records or the outbox when master data is refreshed', async () => {
    const { api, db, store } = await setup();
    const capture = attendancePayload();
    await store.capture(capture);
    await api.post('/inventory/items', { division_id: IDS.division, name: 'Garbage bags', unit: 'nos', ideal_qty: 50 });
    await api.put(`/divisions/${IDS.division}/policy`, await store.masters.getPolicy(IDS.division));
    expect(await store.attendance.get(capture.payload.id)).toMatchObject({ sync_status: 'pending' });
    expect(await db.query('SELECT sync_status, owner_user_id FROM sync_outbox')).toEqual([{ sync_status: 'pending', owner_user_id: IDS.supervisor }]);
  });
});

describe('master-data offline reads and division isolation', () => {
  it('serves cached master data offline only within the user divisions', async () => {
    const { store } = await seededStore();
    const scoped = (permissions) => createLocalApi({ store, getContext: () => ({ userId: IDS.outsider, permissions }) });
    const member = scoped({ [IDS.division]: FIELD_PERMS }); // read-only member
    expect((await member.get('/complaints/categories', { division_id: IDS.division })).length).toBe(2);
    expect((await member.get('/complaints/departments', { division_id: IDS.division })).length).toBe(1);
    expect((await member.get('/inventory/items', { division_id: IDS.division })).length).toBe(1);
    expect((await member.get(`/divisions/${IDS.division}/policy`)).passenger_pnr_required).toBe(true);
    expect((await member.get('/feedback/question-banks', { division_id: IDS.division })).map((b) => b.id)).toEqual([IDS.passengerBank]);
    expect((await member.get('/feedback/question-banks')).map((b) => b.id).sort()).toEqual([IDS.globalBank, IDS.railwayBank].sort());

    const outsider = scoped({ [IDS.otherDivision]: ADMIN_PERMS }); // admin elsewhere
    for (const [path, query] of [
      ['/complaints/categories', { division_id: IDS.division }], ['/complaints/departments', { division_id: IDS.division }],
      ['/inventory/items', { division_id: IDS.division }], [`/divisions/${IDS.division}/policy`], ['/feedback/question-banks', { division_id: IDS.division }],
    ]) {
      await expect(outsider.get(path, query), path).rejects.toMatchObject({ status: 403, code: 'division_forbidden' });
    }
  });

  it('keeps stored master data across a reload of the database', async () => {
    const filename = `/masters-${crypto.randomUUID()}.db`;
    const first = await seededStore({ filename });
    await first.store.ingestResponse('POST', '/inventory/items', { id: uid(805), division_id: IDS.division, name: 'Hand towels', unit: 'nos', ideal_qty: 20, is_active: true });
    await first.db.close();
    const store = createLocalStore({ db: await createMemoryDb({ filename }), files: first.files, now: () => NOW, logger: null });
    expect((await store.masters.listItems({ divisionId: IDS.division })).map((i) => i.name)).toEqual(['Hand towels', 'Phenyl']);
  });
});

describe('division policy defaults', () => {
  // The policy form validates the whole policy before it asks to save, so a field the app has no default
  // for leaves the form unsaveable (masterData.offline.spec.js hung on exactly that). Read the server's
  // PolicySettings field names straight from the schema so a new server field cannot be missed here.
  const schema = readFileSync(new URL('../../backend/app/schemas/policy.py', import.meta.url), 'utf8');
  const body = schema.slice(schema.indexOf('class PolicySettings'));
  const serverFields = [...body.matchAll(/^ {4}([a-z_]+): /gm)].map((m) => m[1]).sort();

  it('has a default for every server policy field, and no others', async () => {
    const { DEFAULT_POLICY } = await import('../../src/database/masterDataRepository.js');
    expect(serverFields.length).toBeGreaterThan(20);
    expect(Object.keys(DEFAULT_POLICY).sort()).toEqual(serverFields);
  });

  it('puts every server policy field on the form', async () => {
    const { POLICY_FIELDS } = await import('../../src/utils/masterValidation.js');
    expect(POLICY_FIELDS.map((f) => f.key).sort()).toEqual(serverFields.filter((k) => k !== 'report_header'));
  });

  it('is a policy the form accepts as it stands', async () => {
    const { DEFAULT_POLICY } = await import('../../src/database/masterDataRepository.js');
    const { validatePolicy } = await import('../../src/utils/masterValidation.js');
    expect(validatePolicy({ ...DEFAULT_POLICY })).toEqual({});
  });
});
