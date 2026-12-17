// One journey as the report endpoints answer it (GET /reports/journey-report, attendance-summary,
// inspection-list, feedback-sheet, railway-feedback-sheets, psi-statement with journey_id).
export const journey = {
  sr: 1, journey_id: 'j1', train_id: 't1', train: '18237 - 18238', train_name: 'CHHATTISGARH EXP', ac: 1, nac: 1, journey_date: '2026-12-03',
  end_date: '2026-12-04', staff: 1, attendance_done: 1, attendance_expected: 2, feedback_done: 1, feedback_target: 4, inspections_done: 1, inspections_required: 8,
};
const train = { train_no: '18237', name: 'CHHATTISGARH EXP' };
const fix = { latitude: 22.35, longitude: 82.68, location_name: 'Korba' };
const answers = [{ position: 1, question: 'Cleaning of toilets', question_hi: null, answer_type: 'rating', options: ['Poor', 'Average', 'Good', 'Very Good', 'Excellent'], picked: [3], text: null }];
const entry = { id: 'f1', psi: 75, scores: [{ position: 1, score: 0.75 }], total: 4, time: '2026-12-03T10:00:00+05:30', coach_code: 'B1', answers, ...fix };
const sheet = {
  journey_id: 'j1', train_no: '18237', train_name: 'CHHATTISGARH EXP', linked_train_no: '18238', linked_train_name: 'RETURN', journey_date: '2026-12-03',
  end_date: '2026-12-04', days: 2, weighting: ['equal'], responses: 1, total: 4, psi: 75,
};
const row = (e) => ({ coach_code: 'B1', days: { 1: [e], 2: [] }, responses: 1, total: 4, psi: 75 });

export const book = {
  summary: { train, journeys: [journey] },
  att: { train, journeys: [{
    journey_id: 'j1', journey_date: '2026-12-03', train: '18237 - 18238', days: 2, target: 1, present: 0,
    stages: [{ label: 'Kothari Road' }, { label: 'Champa Jn' }],
    staff: [{ slot: 'EHK', name: 'Ajeet Kumar Singh', emp_id: 'Bsp/0078', stages: [true, false],
      photos: [{ media_id: 'm-att', method: 'face', at: '2026-12-03T08:00:00+05:30', ...fix }, null] }],
  }] },
  insp: {
    train, truncated: false,
    items: [{ id: 'i1', at: '2026-12-03T09:00:00+05:30', train_no: '18237', train_name: 'CHHATTISGARH EXP', journey_date: '2026-12-03', journey_id: 'j1',
      coach_code: 'B1', comments: 'Floor cleaned', phase: 'B', day: 1, round: 1, photo_media_id: 'm-insp', video_media_id: null, inspector: 'Ajeet Kumar Singh',
      verification_status: 'verified', ...fix }],
    journeys: [{ id: 'j1', train_no: '18237', train_name: 'CHHATTISGARH EXP', linked_train_no: '18238', linked_train_name: 'RETURN', journey_date: '2026-12-03',
      end_date: '2026-12-04', days: 2, inspection_columns: 2, coaches: ['B1', 'S1'] }],
  },
  sheet: { ...sheet, rows: [row({ ...entry, passenger_name: 'Passenger One', mobile_masked: '80XXXXXX47', pnr: '1234567890', pnr_status: 'valid', train_no: '18237' })] },
  railway: [{ ...sheet, rows: [row({ ...entry, id: 'r1', official_name: 'Official One', railway_employee_id: 'R1', designation: 'CTI', verification_status: 'verified', comments: 'Good' })] }],
  psi: { train, directions: [1, 2], journeys: [{ journey_date: '2026-12-03', train: '18237 - 18238', train_name: 'CHHATTISGARH EXP', ac: 1, nac: 1, target_janitors: 1,
    coaches: [{ sr: 1, coach_code: 'B1', psi: { 1: 75, 2: null }, average: 75 }] }] },
};
