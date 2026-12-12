// The inspection photo sheet (WorkStatements.jsx inspectionSheetGrids): coach x journey day x before/after,
// coaches in rake order, every photo of a slot in its cell, and a PDF that embeds several photos per cell.
import { describe, expect, it } from 'vitest';
import { cellOf, cellPhotos, pdfBook, place } from '../../src/utils/exporters.js';
import { inspectionGrid, inspectionSheetGrids, inspectionSheets, photoLayout } from '../../src/pages/ops/WorkStatements.jsx';
import { inspectionStatus } from '../../src/utils/inspectionRounds.js';
import { gridPhotoIds } from '../../src/utils/reportPhotos.js';

const item = (o) => ({
  id: `${o.coach}${o.day}${o.phase}${o.round}`, at: '2026-12-03T19:33:00+05:30', train_no: '11702', train_name: 'MOOK MATI EXP',
  journey_date: '2026-12-03', journey_id: 'j1', coach_code: o.coach, day: o.day, phase: o.phase, round: o.round,
  photo_media_id: `m-${o.coach}${o.day}${o.phase}${o.round}`, verification_status: 'verified', latitude: 22.99, longitude: 79.87, location_name: 'Jabalpur',
});
const data = {
  items: [item({ coach: 'B1', day: 1, phase: 'A', round: 2 }), item({ coach: 'B1', day: 1, phase: 'A', round: 1 }),
    item({ coach: 'A1', day: 2, phase: 'B', round: 1 }), item({ coach: 'X9', day: 1, phase: 'A', round: 1 })],
  journeys: [{ id: 'j1', train_no: '11702', train_name: 'MOOK MATI EXP', linked_train_no: '11701', linked_train_name: 'MOOK MATI RET',
    journey_date: '2026-12-03', end_date: '2026-12-04', days: 2, coaches: ['A1', 'B1', 'B2'] }],
};

describe('inspection photo sheet', () => {
  it('has one row per coach, in rake order, with all photos of a round together', () => {
    const [sh] = inspectionSheets(data);
    expect(sh.rows).toEqual(['A1', 'B1', 'X9']); // B2 has nothing; X9 is not in the rake but was inspected
    expect(sh.title).toBe('11702 (MOOK MATI EXP) - 11701 (MOOK MATI RET) (03-12-2026 To 04-12-2026)');
    const [g] = inspectionSheetGrids(data);
    expect(g.head[1]).toEqual(['B', 'A', 'B', 'A']);
    expect(place(g.head).map((p) => [p.c, p.cs])).toEqual([[0, 1], [1, 2], [3, 2], [1, 1], [2, 1], [3, 1], [4, 1]]);
    expect(g.body.map((r) => cellOf(r[0]).content)).toEqual(['A1', 'B1', 'X9']);
    expect(cellPhotos(g.body[1][2])).toEqual(['m-B11A1', 'm-B11A2']); // D1 / A, by round
    expect(gridPhotoIds(g)).toHaveLength(4);
  });

  it('shows every round, with Before and After as ticked in Train Master, photos or not', () => {
    const columns = (before, after, items) => inspectionSheetGrids({ items, journeys: [{ ...data.journeys[0], days: 6, inspection_columns: 6,
      before_inspection_enabled: before, after_inspection_enabled: after }] })[0].head;
    const after = [item({ coach: 'B1', day: 1, phase: 'A', round: 1 })];
    expect(columns(true, true, after)[1]).toEqual(Array(6).fill(['B', 'A']).flat());
    expect(columns(false, true, after)[1]).toEqual(Array(6).fill('A'));
    expect(columns(false, true, after)[0].slice(1).map((x) => x.content)).toEqual([1, 2, 3, 4, 5, 6].map((n) => `Round ${n}`));
    // Recorded before the phase was switched off: still shown.
    expect(columns(true, false, after)[1].slice(0, 2)).toEqual(['B', 'A']);
  });

  it('has no address text in the PDF, only the number and time below each photo', () => {
    const [g] = inspectionSheetGrids(data, 'pdf');
    expect(g.body[1][2].content).toBe('');
    expect(g.body[1][2].captions['m-B11A1']).toMatch(/^R1 (\d\d-\d\d )?\d\d:\d\d$/);
    // Taken before photos were stamped: the place is drawn into the photo instead.
    expect(g.pdf.bands['m-B11A1'][0]).toBe('Jabalpur');
    const stamped = { ...data.items[0], at: '2026-12-08T15:43:00+05:30' };
    expect(inspectionSheetGrids({ ...data, items: [stamped] }, 'pdf')[0].pdf.bands).toEqual({});
  });

  it('draws the photos small enough for 25 in a round, wrapping them, and keeps a coach on one page', () => {
    const perRow = ({ columnWidths, photoPt }, k) => Math.floor((columnWidths[k + 1] - 4) / (photoPt * 0.75 + 2));
    const one = photoLayout([[6, 0, 0, 0, 0, 0], [8, 0, 0, 0, 0, 0], [6, 0, 0, 0, 0, 0]], 28);
    expect(one.photoPt).toBe(60);
    expect(one.columnWidths.slice(2)).toEqual([28, 28, 28, 28, 28]);
    // The same size whether a round has 6 photos or 25: 25 fit on the coach's row.
    const full = photoLayout([[25, 0, 0, 0, 0, 0]], 28);
    expect(full.photoPt).toBe(60);
    expect(Math.ceil(25 / perRow(full, 0)) * (full.photoPt + 9)).toBeLessThanOrEqual(680);
    expect(photoLayout([[8, 1, 0, 0, 0, 0]], 28).photoPt).toBe(60);
    for (const counts of [[8, 0, 0, 0, 0, 0], Array(6).fill(6), Array(6).fill(21), Array(12).fill(25), [0, 0], [1, 21, 0]]) {
      const layout = photoLayout([counts, counts.map(() => 0)], 20);
      expect(layout.columnWidths.reduce((n, w) => n + w, 0)).toBeLessThanOrEqual(555.01);
      counts.forEach((n, k) => { if (n) expect(Math.ceil(n / perRow(layout, k)) * (layout.photoPt + 9)).toBeLessThanOrEqual(680); });
    }
  });

  it('labels round columns and inspections for a train with round columns', () => {
    const [g] = inspectionSheetGrids({ ...data, journeys: [{ ...data.journeys[0], inspection_columns: 2 }] });
    expect(g.head[0].slice(1).map((c) => cellOf(c).content)).toEqual(['Round 1', 'Round 2']);
    expect(cellOf(g.body[1][2]).content).toMatch(/^I1 /);
  });

  it('pieces journeys together from the inspections when the server sends none', () => {
    const sheets = inspectionSheets({ items: data.items.map(({ journey_id, ...r }) => r) });
    expect(sheets).toHaveLength(1);
    expect(sheets[0].columns).toEqual([1, 2].flatMap((day) => ['B', 'A'].map((phase) => ({ day, phase }))));
  });

  it('draws several photos in one PDF cell', async () => {
    const [g] = inspectionSheetGrids(data, 'pdf');
    // 1x1 white JPEG
    const jpeg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';
    const photos = Object.fromEntries(gridPhotoIds(g).map((id) => [id, { data: jpeg, w: 4, h: 3 }]));
    const bytes = await pdfBook([{ ...g, photos }]);
    expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe('%PDF-');
  });
});

describe('inspection status', () => {
  it('is Done on the server and Draft while only on this device, whatever an old review said', () => {
    expect(['verified', 'rejected', 'pending'].map((verification_status) => inspectionStatus({ verification_status }).label)).toEqual(['Done', 'Done', 'Done']);
    expect(inspectionStatus({ sync_status: 'synced' }).label).toBe('Done');
    expect(['pending', 'conflict', 'rejected'].map((sync_status) => inspectionStatus({ sync_status }).label)).toEqual(['Draft', 'Draft', 'Draft']);
    const g = inspectionGrid({ items: [{ ...data.items[0], verification_status: 'rejected' }] }, { date_from: '2026-12-03', date_to: '2026-12-04' });
    expect(g.body[0][8]).toBe('Done');
  });
});

describe('location band on photos taken before stamping', async () => {
  const { legacyBand } = await import('../../src/utils/capture.js');
  const fix = { latitude: 23.045559, longitude: 72.50802, location_name: 'Zion Z1, Thaltej, Ahmedabad' };
  it('gives an older photo its place, coordinates and capture time', () => {
    const lines = legacyBand({ ...fix, at: '2026-12-03T19:14:45+05:30' });
    expect(lines[0]).toBe('Zion Z1, Thaltej, Ahmedabad');
    expect(lines[1]).toMatch(/^23\.04556, 72\.50802 · 03 Dec 2026/);
  });
  it('shows coordinates alone when no place was looked up', () => {
    const lines = legacyBand({ ...fix, location_name: null, at: '2026-12-03T19:14:45+05:30' });
    expect(lines).toHaveLength(2);
    expect(lines[1]).not.toMatch(/Address pending/);
  });
  it('gives nothing to a photo that already carries the stamp, or has no fix', () => {
    expect(legacyBand({ ...fix, at: '2026-12-04T13:00:00+05:30' })).toBeNull();
    expect(legacyBand({ at: '2026-12-03T19:14:45+05:30' })).toBeNull();
  });
});
