// Device-side authorization, mirroring the FastAPI rules (backend app/security/principal.py and the
// p.require / p.has checks in app/services/*). The server stays authoritative; these checks stop the
// device from saving offline what the server would refuse, and keep one user's local data away from
// another user of the same device.
//
// `permissions` is the cached /auth/me `divisions` map: { divisionId: [permission, ...] }.
import { LocalRuleError } from '../database/errors.js';

export const hasPermission = (permissions, perm, divisionId) => !!permissions?.[divisionId]?.includes(perm);

export const divisionsWith = (permissions, ...perms) =>
  Object.keys(permissions ?? {}).filter((d) => perms.some((p) => hasPermission(permissions, p, d)));

// Capture permission per operation, and the permission that lets a non-participant (not the
// journey's supervisor or allocated staff) capture anyway. Attendance has its own participant rule
// (employee / supervisor / attendance.review) in attendanceRepository.
// `module`: the client (office) module this capture belongs to. The office's subscription is checked
// before the user's permission, because "your organisation does not have this module" and "you do not
// have this permission" are different answers and only one of them is about the person holding the phone.
export const CAPTURE_RULES = {
  'attendance.create': { permission: 'attendance.submit', module: 'attendance' },
  'inspection.create': { permission: 'inspections.submit', participantOverride: 'inspections.review', module: 'inspections' }, // services/inspections.py create
  'feedback.passenger.start': { permission: 'feedback.collect', participantOverride: 'feedback.review', module: 'feedback' }, // feedback.py _require_journey_staff
  'feedback.railway.create': { permission: 'feedback.railway.submit', participantOverride: 'feedback.review', module: 'feedback' },
  'complaint.create': { permission: 'complaints.create', module: 'complaints' },
  'inventory.record': { permission: 'inventory.transact', participantOverride: 'journeys.manage', module: 'inventory' }, // inventory.py record
  'security.event': { permission: null, module: null }, // any signed-in user reports what their device observed
  // services/station_activities.py create: the activity's own submit right and module, and only the journey's
  // supervisor or allocated staff, with no reviewer override. Both depend on the record's activity_type.
  'station_activity.create': {
    permission: (p) => `${p?.activity_type}.submit`, module: (p) => p?.activity_type ?? null, participantRequired: true,
  },
};

// A rule's permission or module may depend on the record (station activities: on its activity_type).
const resolveRule = (rule, payload) => ({
  ...rule,
  permission: typeof rule.permission === 'function' ? rule.permission(payload) : rule.permission,
  module: typeof rule.module === 'function' ? rule.module(payload) : rule.module,
});

// The modules the actor's client is subscribed to, or null when there is nothing to gate (Super Admin,
// demo mode). `actor.modules` is set from the cached /auth/me client summary, so this holds offline too.
export const captureModuleAllowed = (rule, modules) => !rule.module || !modules || modules.includes(rule.module);

export function isParticipant(journey, userId) {
  return journey.supervisor_id === userId || journey.staff.some((s) => s.user_id === userId && !s.removed_at);
}

// Throws LocalRuleError when `actor` may not capture `type` in `divisionId` (for `journey`, if any).
// `payload`: the record, for rules that depend on it.
export function authorizeCapture(type, { actor, divisionId, journey, payload = null }) {
  if (!actor?.id) throw new LocalRuleError('unauthenticated', 'Sign in to record operational data.');
  if (!CAPTURE_RULES[type]) throw new LocalRuleError('unsupported_operation', `Operation ${type} cannot be captured offline.`);
  const rule = resolveRule(CAPTURE_RULES[type], payload);
  // Refused on the device as well as on the server: a record captured offline for a module the office
  // does not pay for would only be rejected at sync, hours later, with the work already done.
  if (!captureModuleAllowed(rule, actor.modules)) {
    throw new LocalRuleError('module_disabled', `${rule.module} is not part of your organisation's subscription.`);
  }
  if (rule.permission === null) return;
  if (!divisionId) return; // the record's own validation reports the missing journey/division
  if (!actor.permissions?.[divisionId]) throw new LocalRuleError('division_forbidden', 'Outside your authorized divisions.');
  if (!hasPermission(actor.permissions, rule.permission, divisionId)) {
    throw new LocalRuleError('permission_denied', `You do not have permission ${rule.permission} in this division.`);
  }
  if (journey && rule.participantOverride && !isParticipant(journey, actor.id)
    && !hasPermission(actor.permissions, rule.participantOverride, divisionId)) {
    throw new LocalRuleError('not_journey_staff', 'Only the journey supervisor or allocated staff may record this.');
  }
  if (journey && rule.participantRequired && !isParticipant(journey, actor.id)) {
    throw new LocalRuleError('not_journey_staff', 'Only the journey supervisor or allocated staff may record this.');
  }
}

// Station activities on screens (CP: garbage / watering). `me`: the cached /auth/me profile. Mirrors the backend:
// the office's module, then the activity's read or submit right in the journey's division; capturing also needs
// submit and to be on the journey. The server re-checks every one of these.
export function stationActivityAccess(me, activity, journey) {
  const modules = me?.client?.modules ?? null;
  const perms = me?.divisions ?? {};
  const userId = me?.user?.id;
  if (!journey || !userId || (modules && !modules.includes(activity))) return { view: false, capture: false };
  const submit = hasPermission(perms, `${activity}.submit`, journey.division_id);
  const read = hasPermission(perms, `${activity}.read`, journey.division_id);
  return { view: submit || read, capture: submit && isParticipant(journey, userId) };
}

// Backend journeys.can_see: journeys.read_all sees the division's journeys; journeys.read sees only
// journeys the user supervises or is allocated to.
export function canSeeJourney(permissions, userId, journey) {
  if (!journey) return false;
  if (hasPermission(permissions, 'journeys.read_all', journey.division_id)) return true;
  return hasPermission(permissions, 'journeys.read', journey.division_id) && isParticipant(journey, userId);
}

// Record-level actions of the operational modules (CP-04 to CP-10). Each mirrors the backend check named
// beside it and is evaluated in the RECORD's division, never "any division". These only decide which
// actions a screen offers; every one of these actions is online only and the server re-checks it.
const OPEN_JOURNEY = new Set(['scheduled', 'active']);

export const ACTIONS = {
  // services/journeys.py update_journey / assign_supervisor / cancel_journey (+ require_open)
  'journey.manage': (perms, userId, j) => hasPermission(perms, 'journeys.manage', j.division_id) && OPEN_JOURNEY.has(j.state),
  // services/journeys.py add_staff / remove_staff
  'journey.staff': (perms, userId, j) => hasPermission(perms, 'staff.manage', j.division_id) && OPEN_JOURNEY.has(j.state),
  // services/attendance.py review, services/inspections.py review, services/feedback.py review_railway
  'attendance.review': (perms, userId, r) => hasPermission(perms, 'attendance.review', r.division_id),
  'inspection.review': (perms, userId, r) => hasPermission(perms, 'inspections.review', r.division_id),
  'feedback.railway.review': (perms, userId, r) => hasPermission(perms, 'feedback.review', r.division_id),
  // services/feedback.py void_passenger: the collector's own draft, otherwise feedback.review
  'feedback.passenger.void': (perms, userId, f) => f.status !== 'void' && (
    (f.collected_by_id === userId && f.status === 'draft') || hasPermission(perms, 'feedback.review', f.division_id)),
  // services/feedback.py _require_collector: PNR/OTP/complete steps are the collector's
  'feedback.passenger.collect': (perms, userId, f) => f.collected_by_id === userId,
  // services/complaints.py transition: complaints.manage in the division, or the assignee
  'complaint.transition': (perms, userId, c) => c.status !== 'completed'
    && (hasPermission(perms, 'complaints.manage', c.division_id) || (c.assigned_to_id != null && c.assigned_to_id === userId)),
  // services/inventory.py record: inventory.transact + journey staff, or journeys.manage
  'inventory.record': (perms, userId, j) => hasPermission(perms, 'inventory.transact', j.division_id) && OPEN_JOURNEY.has(j.state)
    && (isParticipant(j, userId) || hasPermission(perms, 'journeys.manage', j.division_id)),
};

// `me`: the cached /auth/me profile ({ user, divisions }). False for unknown actions.
export function canAct(me, action, record) {
  const rule = ACTIONS[action];
  if (!rule || !record || !me?.user?.id || !me.divisions?.[record.division_id]) return false;
  return rule(me.divisions, me.user.id, record);
}

// Master-data administration (CP-03): the backend permission per area. Writes are online only and the
// server re-checks them; these decide which actions the screens offer.
export const MASTER_PERMISSIONS = {
  questionBanks: 'questions.manage', // services/feedback.py create_bank / activate_bank
  complaintMasters: 'complaints.masters.manage', // services/complaints.py departments + categories
  inventoryItems: 'inventory.items.manage', // services/inventory.py create_item / update_item
  policies: 'policies.manage', // api/v1/org.py put_policy (the working rules)
  reportHeader: 'report_header.manage', // api/v1/org.py put_policy (the report_header field)
  feedbackForms: 'feedback_forms.manage', // services/clients.py set_feedback_forms
};

const SUPER_ADMIN_ROLE = 1;

// `divisionId` null = the global default question banks, which only a Super Admin may manage.
export function canManageMaster(me, area, divisionId) {
  if (!me?.user) return false;
  if (divisionId == null) return area === 'questionBanks' && me.user.role_id === SUPER_ADMIN_ROLE;
  return hasPermission(me.divisions, MASTER_PERMISSIONS[area], divisionId);
}
