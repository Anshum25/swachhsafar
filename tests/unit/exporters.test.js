// Report exports (src/utils/exporters.js): the stored zip is a valid .xlsx container, merged cells land
// where the on-screen table puts them, and the PDF is a real PDF.
import { describe, expect, it } from 'vitest';
import { crc32, pdfBytes, place, splitRowSpans, xlsxBytes } from '../../src/utils/exporters.js';
import { attendanceGrid, feedbackSheetGrid, passengerSheet, psiGrid, railwaySheetGrid, railwaySheetLines, stamp } from '../../src/pages/ops/WorkStatements.jsx';

// Reads a stored (uncompressed) zip back into { name: text }.
function unzip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dec = new TextDecoder();
  const out = {};
  let at = 0;
  while (view.getUint32(at, true) === 0x04034b50) {
    const size = view.getUint32(at + 18, true);
    const nameLen = view.getUint16(at + 26, true);
    const name = dec.decode(bytes.subarray(at + 30, at + 30 + nameLen));
    const body = bytes.subarray(at + 30 + nameLen, at + 30 + nameLen + size);
    expect(view.getUint32(at + 14, true)).toBe(crc32(body));
    out[name] = dec.decode(body);
    at += 30 + nameLen + size;
  }
  return out;
}

const q = { date_from: '2026-11-01', date_to: '2026-11-30' };
const psi = {
  train: { train_no: '12189', name: 'MAHAKAUSHAL EXP' },
  directions: ['1', '2'],
  journeys: [{ journey_date: '2026-11-01', train: '12189 - 12190', train_name: 'MAHAKAUSHAL EXP', ac: 9, nac: 7, target_janitors: 4,
    coaches: [{ sr: 1, coach_code: 'A1', psi: { 1: 90, 2: 100 }, average: 95 }, { sr: 2, coach_code: 'A2', psi: { 1: null, 2: 100 }, average: 100 }] }],
};

describe('report exports', () => {
  it('crc32 matches the reference value', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });

  it('places cells around row and column spans', () => {
    const g = psiGrid(psi, q);
    const head = place(g.head);
    expect(head.find((p) => p.cell.content === 'Total No of Coaches')).toMatchObject({ r: 1, c: 2, cs: 2 });
    expect(head.filter((p) => p.r === 1).map((p) => p.c)).toEqual([2, 7, 8]);
    const body = place(g.body);
    expect(body.filter((p) => p.r === 1).map((p) => [p.c, p.cell.content])).toEqual([[5, 2], [6, 'A2'], [7, '—'], [8, '100.00'], [9, 100]]);
  });

  it('gives the PSI statement a column per feedback asked for, blank where a journey has fewer', () => {
    const coach = (psiByDay, average) => [{ sr: 1, coach_code: 'B3', psi: psiByDay, average }];
    const g = psiGrid({ train: null, days: ['1', '2', '3', '4'], directions: ['1', '2', '3', '4'], journeys: [
      { ...psi.journeys[0], coaches: coach({ 1: null, 2: 100, 3: null, 4: null }, 25) },
      { ...psi.journeys[0], coaches: coach({ 1: 100, 2: null }, 50) },
    ] }, q);
    expect(g.head[1].slice(1)).toEqual(['D1', 'D2', 'D3', 'D4']);
    expect(g.body[0].slice(6)).toEqual(['B3', '—', '100.00', '—', '—', 25]);
    expect(g.body[1].slice(6)).toEqual(['B3', '100.00', '—', '', '', 50]);
  });

  it('shows each passenger feedback its own PSI and the average in the total only: one at 100 of 4 is 25', () => {
    const entry = (score) => ({ psi: score, scores: [{ position: 1, score: score / 100 }], answers: [], time: '2026-12-04T09:20:00Z', latitude: 1, longitude: 2, passenger_name: 'A', mobile: '9' });
    const row = (coach_code, days) => ({ coach_code, days, responses: Object.values(days).flat().length, psi: 100 });
    const sheet = { train_no: '20847', train_name: 'X', journey_date: '2026-12-02', end_date: '2026-12-05', days: 4, responses: 2, psi: 100,
      rows: [row('B3', { 1: [], 2: [entry(100)], 3: [], 4: [] }), row('A2', { 1: [entry(100)], 2: [], 3: [], 4: [] }), row('A1', { 1: [], 2: [], 3: [], 4: [] })] };
    const shown = passengerSheet(sheet);
    expect([shown.psi, shown.rows[0].psi, shown.rows[0].days[2][0].psi, shown.rows[2].psi]).toEqual([25, 25, 100, null]);
    const g = feedbackSheetGrid(sheet);
    expect(g.subtitle).toBe('PSI 25% · 2 feedback');
    expect(g.body.map((r) => r.at(-1))).toEqual([25, 25]);
    expect(g.body[0][2]).toMatch(/^PSI-100\nTime-/);
    // More feedbacks than columns: still never above 100.
    const many = passengerSheet({ ...sheet, rows: [row('B3', { 1: Array(5).fill(entry(100)), 2: [entry(100)], 3: [], 4: [] })] });
    expect(many.psi).toBe(100);
    // The railway sheet keeps each feedback's own PSI beside the Total.
    expect(railwaySheetGrid(sheet).body[0].slice(-2)).toEqual([25, 100]);
  });

  it('names the railway official where the status was, and shows no status', () => {
    const lines = railwaySheetLines({ psi: 100, time: '2026-12-13T11:29:00Z', verification_status: 'verified', comments: null,
      latitude: 24.099159, longitude: 78.103037, location_name: null, official_name: 'V k gupta', railway_employee_id: '9305101656', designation: null });
    expect(lines[2]).toBe('Railway official - V k gupta (9305101656)');
    expect(lines.join('\n')).not.toMatch(/Status|Verified/i);
    expect(lines.at(-1)).toBe('Location - 24.099159, 78.103037');
  });

  it('writes an xlsx workbook with merges, title and numbers', () => {
    const files = unzip(xlsxBytes(psiGrid(psi, q)));
    expect(Object.keys(files)).toEqual(expect.arrayContaining(['[Content_Types].xml', 'xl/workbook.xml', 'xl/styles.xml', 'xl/worksheets/sheet1.xml']));
    const sheet = files['xl/worksheets/sheet1.xml'];
    expect(sheet).toContain('WORK STATEMENT FOR THE PERIOD 01-Nov-2026 to 30-Nov-2026 FOR TRAIN NO- 12189 - 12190 (MAHAKAUSHAL EXP)');
    expect(sheet).toContain('<mergeCell ref="C4:D4"/>'); // Total No of Coaches under AC / NAC
    expect(sheet).toContain('<mergeCell ref="A5:A6"/>'); // the date spans the journey's coaches
    expect(sheet).toMatch(/<c r="C5" s="3"><v>9<\/v><\/c>/);
  });

  it('marks absent stages and janitors in the attendance summary', () => {
    const g = attendanceGrid({ train: null, journeys: [{ journey_date: '2026-08-08', train: '12187 - 12188', days: 2, target: 2, present: 1,
      stages: [{ label: 'Source' }, { label: 'END' }],
      staff: [{ slot: 'EHK', role: 'ACCA-CUM-Supervisor', name: 'A', emp_id: 'E1', stages: [true, true] }, { slot: 'G1', role: 'Janitor', name: 'B', emp_id: 'J1', stages: [false, false] }] }] }, q);
    expect(g.head[0].slice(-2)).toEqual(['Source', 'END']);
    expect(g.head[0][5]).toBe('Role');
    expect(g.body[0][5]).toEqual({ content: 'ACCA-CUM-Supervisor', tone: undefined });
    expect(g.body[1]).toEqual([{ content: 'Janitor', tone: 'mark' }, { content: 'B (J1)', tone: 'mark' }, { content: 'No', tone: 'bad' }, { content: 'No', tone: 'bad' }]);
  });

  it('puts the profile photo under the name, and the Map link, photo, then time in each stage (no coordinates in the PDF)', async () => {
    const at = ['2026-08-08T13:36:48Z', '2026-08-09T06:01:40Z'];
    const g = attendanceGrid({ train: null, journeys: [{ journey_date: '2026-08-08', train: '1 - 2', days: 2, target: 1, present: 1,
      stages: [{ label: 'Source' }, { label: 'END' }],
      staff: [{ slot: 'EHK', role: 'EHK', name: 'A', emp_id: 'E1', photo_media_id: 'p1', stages: [true, true], photos: [
        { media_id: 'm1', latitude: 23.045647, longitude: 72.508027, at: at[0], method: 'face' },
        { media_id: null, latitude: 23.045628, longitude: 72.508041, at: at[1], method: 'fingerprint' }] }] }] }, q);
    const [name, face, finger] = g.body[0].slice(6);
    expect(name).toMatchObject({ content: 'A (E1)', photo: 'p1' });
    expect(face).toMatchObject({ photo: 'm1', below: stamp(at[0]), geo: { lat: 23.045647, lng: 72.508027 } });
    expect(face.content).toBe(`23.045647, 72.508027\n${stamp(at[0])}`); // the Excel, which has no photo or Map link
    expect(finger).toMatchObject({ below: stamp(at[1]), pdf: { content: `${stamp(at[1])}\nFingerprint` } });

    const jpeg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';
    const photos = { m1: { data: jpeg, w: 3, h: 4 }, p1: { data: jpeg, w: 3, h: 4 } };
    const pdf = new TextDecoder('latin1').decode(await pdfBytes({ ...g, photos }));
    expect(pdf).toContain(stamp(at[0]));
    expect(pdf).toContain('Fingerprint');
    expect(pdf).not.toContain('23.045647');
    expect(pdf).not.toContain('72.508041');
    // A photo that could not be loaded leaves its time as the cell's text.
    expect(new TextDecoder('latin1').decode(await pdfBytes({ ...g, photos: {} }))).toContain(stamp(at[0]));
  });

  it('draws a cell spanning rows as joined parts, so a long journey breaks across PDF pages', async () => {
    const rows = splitRowSpans([
      [{ content: 'D', rowSpan: 3 }, { content: 'a' }, { content: 'x', colSpan: 2, rowSpan: 2 }],
      [{ content: 'b' }],
      [{ content: 'c' }, { content: 'y' }, { content: 'z' }],
    ]);
    expect(rows.map((r) => r.map((c) => `${c.content}${c.span ? `:${c.span}` : ''}`))).toEqual([
      ['D:first', 'a', 'x:first'], ['D:mid', 'b', 'x:last'], ['D:last', 'c', 'y', 'z']]);
    expect(rows[1][2].colSpan).toBe(2);
    expect(rows[0][0].rowSpan).toBeUndefined();
    expect(rows[1][0].styles.lineWidth).toEqual({ top: 0, right: 0.4, bottom: 0, left: 0.4 });
    const staff = Array.from({ length: 40 }, (_, i) => ({ slot: `G${i + 1}`, role: 'ACCA-CUM-Supervisor', name: `P${i}`, emp_id: `E${i}`, stages: [true, false] }));
    const bytes = await pdfBytes(attendanceGrid({ train: null, journeys: [{ journey_date: '2026-08-08', train: '1 - 2', days: 2, target: 40, present: 0,
      stages: [{ label: 'Source' }, { label: 'END' }], staff }] }, q));
    expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe('%PDF-');
  });

  it('writes a PDF', async () => {
    const bytes = await pdfBytes(psiGrid(psi, q));
    expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe('%PDF-');
    expect(bytes.length).toBeGreaterThan(1000);
  });
});
