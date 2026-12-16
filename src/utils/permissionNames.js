// Permissions in plain words, for people setting rights (Master data -> Rights & permissions) and reading a
// user's profile. The codes (audit.read, users.manage ...) stay what the server checks
// (backend app/security/catalog.py); only what people read changes here. A code missing from this list is
// still shown, worded from the code itself, so a permission added on the server never disappears.
const NAMES = {
  // Administration
  'audit.read': ['See the activity log', 'Who did what in the app, and when'],
  'charge.manage': ['Hand over a division', "Give someone temporary charge of a division while its in-charge is away"],
  'clients.read': ['See offices and credits', 'Offices (clients), the modules they use and their credit balance'],
  'clients.manage': ['Add and edit offices', 'Create offices (clients) and choose the modules they use'],
  'credits.manage': ['Add credits and set prices', 'Add credits, set the cost per journey and correct a balance'],
  'divisions.manage': ['Add and edit divisions', 'Create stations and headquarters and change their details'],
  'setup.manage': ['Set up stations and trains', "Master data: pick the office's stations and the trains planned from them (Stations & trains)"],
  'permissions.manage': ['Change rights & permissions', 'Decide what each role is allowed to do (this page)'],
  'policies.manage': ['Change division rules', 'Division Policy: attendance, location and other working rules of a division'],
  // Users
  'users.read': ['See staff', 'List staff and open their profiles'],
  'users.manage': ['Add and edit staff', 'Create, edit, move and deactivate staff accounts'],
  'users.kyc.read': ['See staff ID documents', "Staff KYC: Aadhaar, PAN, bank and other personal details"],
  'users.kyc.manage': ['Edit staff ID documents', "Change staff KYC: Aadhaar, PAN, bank and other personal details"],
  // Master data
  'trains.read': ['See trains and coaches', 'Trains, their coaches and inspection settings'],
  'trains.manage': ['Add and edit trains', 'Trains, their coaches and how often coaches are inspected'],
  'questions.manage': ['Edit feedback questions', 'The question banks passengers and railway officials answer'],
  'inventory.items.manage': ['Edit the stock item list', 'The items (soap, phenyl ...) that are issued on journeys'],
  'complaints.masters.manage': ['Edit complaint categories', 'Complaint categories and the departments they go to'],
  'report_header.manage': ['Edit the report header', 'The heading printed at the top of downloaded PDF / Excel reports'],
  'feedback_forms.manage': ['Edit feedback forms (official format)', 'Master data: the words of the paper forms (S4, TS-13, TS-12, S2) and where each is used. Apart from the report'],
  // Journeys
  'journeys.read': ['See their own journeys', 'Journeys this person works on'],
  'journeys.read_all': ['See all journeys', 'Every journey of the division, not only their own'],
  'journeys.manage': ['Create and manage journeys', 'Create, change and cancel journeys, and assign supervisors'],
  'staff.manage': ['Assign staff to journeys', 'Add and remove the staff working on a journey'],
  // Attendance
  'attendance.submit': ['Mark attendance', 'Take attendance photos of the staff on a journey'],
  'attendance.read': ['See attendance', 'Attendance records and photos'],
  'attendance.review': ['Approve attendance', 'Verify or reject attendance records'],
  'attendance.delete': ['Delete attendance', 'Remove an attendance taken by mistake; its stage opens again to be retaken'],
  // Coach inspection
  'inspections.submit': ['Inspect coaches', 'Record coach cleanliness inspections with photos'],
  'inspections.read': ['See inspections', 'Coach inspection records and photos'],
  'inspections.review': ['Approve inspections', 'Verify or reject coach inspections'],
  'inspections.delete': ['Delete inspections', 'Remove an inspection taken by mistake; its slot opens again to be retaken'],
  // Feedback
  'feedback.collect': ['Collect passenger feedback', 'Take feedback from passengers on a journey'],
  'feedback.railway.submit': ['Record railway feedback', "Record a railway official's feedback on a journey"],
  'feedback.read': ['See feedback', 'Passenger and railway feedback'],
  'feedback.review': ['Void passenger feedback', 'Void wrong passenger feedback'],
  // Complaints
  'complaints.create': ['Raise complaints', 'Log a complaint on a journey'],
  'complaints.read': ['See complaints', 'Complaints and where they stand'],
  'complaints.manage': ['Handle complaints', 'Work on, forward and close complaints'],
  // Inventory
  'inventory.read': ['See journey stock', 'What was issued and returned on each journey'],
  'inventory.transact': ['Issue and return stock', 'Record stock given out and taken back on a journey'],
  // Reports
  'reports.read': ['See reports', 'Open the Reports page. Off: none of the reports below'],
  'reports.attendance_summary': ['Attendance summary', 'Report: who marked attendance at each stage, with photos'],
  'reports.journey_full': ['Full journey report', 'Report: attendance, inspections, feedback and PSI of a journey in one'],
  'reports.passenger_feedback': ['Passenger feedback', 'Report: passenger feedback, coach by day'],
  'reports.railway_feedback': ['Railway feedback', 'Report: feedback of railway officials, coach by day'],
  'reports.inspection_list': ['Inspection list', 'Report: every coach inspection with its photos'],
  'reports.psi_statement': ['PSI statement', 'Report: PSI of each coach, day by day'],
  'reports.journey_summary': ['Journey summary', 'Report: done and expected figures of each journey'],
  'reports.inspections': ['Inspections', 'Report: inspections done against required'],
  'reports.psi': ['PSI', 'Report: PSI by journey and by question'],
  'reports.verification': ['PNR / OTP', 'Report: PNR and OTP checks of passenger feedback'],
  'reports.timetables': ['Timetables', "Report: state of each train's timetable"],
  'reports.complaints': ['Complaints', 'Report: complaints by status and category'],
  'reports.inventory': ['Inventory', 'Report: stock issued and returned'],
  'reports.station_activities': ['Station activities', 'Report: garbage collection and carriage watering by station'],
  'reports.feedback_forms': ['Feedback forms (official format)', "Report: each feedback printed on the railway's paper form (S4, TS-13, TS-12, S2)"],
  'dashboard.read': ['See the dashboard', 'Counts and charts on the dashboard'],
  // Photos and files
  'media.upload': ['Upload photos and files', 'Send the photos and files taken in the app'],
  // Garbage collection (station activity)
  'garbage.config.manage': ['Set up garbage collection', 'Switch garbage collection on for a train and choose its stations'],
  'garbage.submit': ['Record garbage collection', "Photograph the garbage collection at a journey's stations"],
  'garbage.read': ['See garbage collection', 'Garbage collection records, photos and the station-wise report'],
  // Carriage watering (station activity)
  'watering.config.manage': ['Set up carriage watering', 'Switch carriage watering on for a train and choose its stations'],
  'watering.submit': ['Record carriage watering', "Photograph the carriage watering at a journey's stations"],
  'watering.read': ['See carriage watering', 'Carriage watering records, photos and the station-wise report'],
  // Employee attendance (office staff, apart from journeys)
  'employee_attendance.submit': ['Check in and out', 'Check in and out with a selfie at your work location'],
  'employee_attendance.read': ['See employee attendance', "Everyone's check-ins and check-outs, their selfies and the report"],
  'employee_attendance.locations.manage': ['Set up work locations', 'Add work locations and choose which employees check in at each'],
};

// Plain name of a permission ("audit.read" -> "See the activity log").
export function permissionName(code) {
  if (NAMES[code]) return NAMES[code][0];
  const words = String(code ?? '').replace(/[._]+/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : '';
}

// One line on what the permission allows; the server's own description when this list does not know it.
export function permissionHint(code, fallback = '') {
  return NAMES[code]?.[1] ?? fallback;
}

// The heading a permission is listed under on a user's profile (the rights page groups by the server's module).
const GROUP_BY_PREFIX = {
  audit: 'Administration', charge: 'Administration', clients: 'Administration', credits: 'Administration',
  divisions: 'Administration', permissions: 'Administration', policies: 'Administration', users: 'Staff',
  trains: 'Master data', questions: 'Master data', journeys: 'Journeys', staff: 'Journeys',
  attendance: 'Attendance', inspections: 'Coach inspection', feedback: 'Feedback', complaints: 'Complaints',
  inventory: 'Inventory', reports: 'Reports', dashboard: 'Reports', media: 'Photos and files',
  garbage: 'Garbage collection', watering: 'Carriage watering', employee_attendance: 'Employee attendance',
};
const GROUP_BY_CODE = {
  'inventory.items.manage': 'Master data', 'complaints.masters.manage': 'Master data', 'policies.manage': 'Master data',
  'report_header.manage': 'Master data', 'feedback_forms.manage': 'Master data', 'setup.manage': 'Master data',
};
export function permissionGroup(code) {
  return GROUP_BY_CODE[code] ?? GROUP_BY_PREFIX[String(code ?? '').split('.')[0]] ?? 'Other';
}
