// The reports of the Reports page, in tab order, each with the right that opens it (backend app/security/catalog.py
// REPORT_RIGHTS). Role rights > Reports decides which of them a role has in an office or a station; `reports.read`
// is the switch for the page as a whole, and the server sends none of these rights without it.
export const REPORTS = [
  { value: 'attendance-summary', label: 'Attendance summary', right: 'reports.attendance_summary' },
  { value: 'journey-full', label: 'Full journey report', right: 'reports.journey_full' },
  { value: 'sheet', label: 'Passenger feedback', right: 'reports.passenger_feedback' },
  { value: 'railway-sheet', label: 'Railway feedback', right: 'reports.railway_feedback' },
  { value: 'inspection-list', label: 'Inspection list', right: 'reports.inspection_list' },
  { value: 'psi-statement', label: 'PSI statement', right: 'reports.psi_statement' },
  { value: 'journey-report', label: 'Journey summary', right: 'reports.journey_summary' },
  { value: 'inspections', label: 'Inspections', right: 'reports.inspections' },
  { value: 'psi', label: 'PSI', right: 'reports.psi' },
  { value: 'verification', label: 'PNR / OTP', right: 'reports.verification' },
  { value: 'timetables', label: 'Timetables', right: 'reports.timetables' },
  { value: 'complaints', label: 'Complaints', right: 'reports.complaints' },
  { value: 'inventory', label: 'Inventory', right: 'reports.inventory' },
  { value: 'station-activities', label: 'Station activities', right: 'reports.station_activities' },
];
export const REPORT_RIGHTS = REPORTS.map((r) => r.right);

// The right behind GET /reports/<kind> for the reports this device can work out itself (services/localApi.js).
export const LOCAL_REPORT_RIGHT = {
  attendance: 'reports.attendance_summary', inspections: 'reports.inspections', 'feedback/passenger': 'reports.passenger_feedback',
  'feedback/railway': 'reports.railway_feedback', psi: 'reports.psi', 'psi/questions': 'reports.psi', complaints: 'reports.complaints',
  inventory: 'reports.inventory',
};
