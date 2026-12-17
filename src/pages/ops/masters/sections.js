// The Master Data subsections: one registry for the secondary sidebar, the phone section menu and the
// routes #/masters/<key>. `show(can)` mirrors what the old tab strip offered (the server re-checks every call).
import {
  BoxIcon, BriefcaseIcon, ChartIcon, ClipboardListIcon, DatabaseGridIcon, FlagIcon, PinIcon, SettingsIcon, ShieldIcon, TrainIcon, UsersIcon,
} from '../../../components/Icons.jsx';

export const MASTER_GROUPS = ['Organisation', 'Feedback & complaints', 'Operations'];

const SUPER_ADMIN = 1;

export const MASTER_SECTIONS = [
  { key: 'trains', group: 'Organisation', label: 'Trains & Coaches', hint: 'Trains, coaches, rounds', Icon: TrainIcon, show: (can) => can('trains.read') || can('trains.manage') },
  { key: 'users', group: 'Organisation', label: 'Users', hint: 'Staff, sign-in, biometrics', Icon: UsersIcon, show: (can) => can('users.read') },
  { key: 'divisions', group: 'Organisation', label: 'Divisions', hint: 'Railway divisions', Icon: DatabaseGridIcon },
  // Clients (offices): modules and the prepaid wallet. A client's own administrator sees it read-only;
  // creating offices, changing modules and moving credits are the Super Admin's (the server enforces it).
  { key: 'clients', group: 'Organisation', label: 'Clients & Credits', hint: 'Offices, modules, prepaid credits', Icon: BriefcaseIcon, show: (can) => can('clients.read') },
  // The office's stations and the trains planned from them (OfficeSetup.jsx): its own right, setup.manage
  // (Role rights > Master data; the Super Admin and office Admins by default). The server checks it on every call.
  { key: 'setup', group: 'Organisation', label: 'Stations & trains', hint: 'From the railway network', Icon: TrainIcon, show: (can) => can('setup.manage') },
  // Role rights: the default grants and the office / division overrides. The Super Admin's alone -- nobody
  // else sees the section or can read or change a right (backend services/org._require_grant_scope).
  { key: 'roles', group: 'Organisation', label: 'Role rights', hint: 'What each role may do', Icon: ShieldIcon, show: (can, roleId) => roleId === SUPER_ADMIN },
  // Shown to the roles given their right in Role rights > Master data (the server checks it on every change).
  // `module`: the client module the list configures -- an office that has not subscribed to it does not see
  // the section (the server strips the manage right with the module, app/security/catalog.py).
  { key: 'questions', group: 'Feedback & complaints', label: 'Question Banks', hint: 'Feedback questionnaires', Icon: ClipboardListIcon, module: 'feedback', show: (can) => can('questions.manage') },
  { key: 'categories', group: 'Feedback & complaints', label: 'Complaint Categories', hint: 'Types of complaint', Icon: FlagIcon, module: 'complaints', show: (can) => can('complaints.masters.manage') },
  { key: 'departments', group: 'Feedback & complaints', label: 'Complaint Departments', hint: 'Who resolves them', Icon: BriefcaseIcon, module: 'complaints', show: (can) => can('complaints.masters.manage') },
  // The office's four paper feedback forms (header / footer wording, where each is used): its own right,
  // feedback_forms.manage, apart from the report's (backend services/clients.set_feedback_forms).
  { key: 'feedback-forms', group: 'Feedback & complaints', label: 'Feedback forms', hint: 'AC, Non-AC, Vande Bharat, SMC', Icon: ClipboardListIcon, module: 'feedback_forms', show: (can) => can('feedback_forms.manage') },
  { key: 'items', group: 'Operations', label: 'Inventory Items', hint: 'Consumables and units', Icon: BoxIcon, module: 'inventory', show: (can) => can('inventory.items.manage') },
  // Employee attendance: the places Employees check in at, and who checks in where (WorkLocations.jsx).
  { key: 'work-locations', group: 'Operations', label: 'Work locations', hint: 'Where employees check in', Icon: PinIcon, module: 'employee_attendance', show: (can) => can('employee_attendance.locations.manage') },
  { key: 'policy', group: 'Operations', label: 'Division Policy', hint: 'Operating rules', Icon: SettingsIcon, show: (can) => can('policies.manage') },
  // Free text printed at the top of downloaded reports; saved with the division policy, its own right.
  { key: 'report-header', group: 'Operations', label: 'Report header', hint: 'Heading on PDF / Excel reports', Icon: ChartIcon, show: (can) => can('report_header.manage') },
];

// `roleId`: the signed-in user's role (1 = Super Admin), for the sections only one role may open.
// `modules`: the client's subscribed modules (session.modules), or null for "do not gate" (Super Admin, demo).
export const visibleSections = (can, roleId = null, modules = null) => MASTER_SECTIONS.filter((s) =>
  (!s.module || !modules || modules.includes(s.module)) && (!s.show || s.show(can, roleId)));

// The sections whose content is one division's (or, for Role rights, one office's and one division's): the
// page header's office / division pickers apply to them, and only to them. Clients & Credits, Divisions and
// Stations & trains list or pick offices themselves, Question Banks lists every bank with the station it is
// used at, and a user's profile is one person, so the pickers would change nothing there and are not shown.
const DIVISION_SCOPED = new Set(['trains', 'users', 'roles', 'categories', 'departments', 'items', 'work-locations', 'policy', 'report-header', 'feedback-forms']);
export const usesDivisionFilter = (section, userId = null) => DIVISION_SCOPED.has(section) && !(section === 'users' && userId);

// '/masters/users/abc' -> 'users'; '/masters' -> null.
export const sectionOf = (path) => (path.startsWith('/masters/') ? path.split('/')[2] || null : null);
