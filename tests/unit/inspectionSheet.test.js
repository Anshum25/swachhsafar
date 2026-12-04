// The inspection photo sheet (WorkStatements.jsx inspectionSheetGrids): coach x journey day x before/after,
// coaches in rake order, every photo of a slot in its cell, and a PDF that embeds several photos per cell.
import { describe, expect, it } from 'vitest';
import { cellOf, cellPhotos, pdfBook, place } from '../../src/utils/exporters.js';
import { inspectionSheetGrids, inspectionSheets } from '../../src/pages/ops/WorkStatements.jsx';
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
  it('lays coaches out in rake order with a B and an A column per day', () => {
    const [sh] = inspectionSheets(data);
    expect(sh.rows).toEqual(['A1', 'B1', 'X9']); // B2 has nothing; X9 is not in the rake but was inspected
    expect(sh.title).toBe('11702 (MOOK MATI EXP) - 11701 (MOOK MATI RET) (03-12-2026 To 04-12-2026)');
    const [g] = inspectionSheetGrids(data);
    expect(g.head[1]).toEqual(['B', 'A', 'B', 'A']);
    expect(place(g.head).map((p) => [p.c, p.cs])).toEqual([[0, 1], [1, 2], [3, 2], [1, 1], [2, 1], [3, 1], [4, 1]]);
    const b1 = g.body[1];
    expect(cellOf(b1[0]).content).toBe('B1');
    expect(cellPhotos(b1[2])).toEqual(['m-B11A1', 'm-B11A2']); // D1 / A, by round
    expect(cellPhotos(b1[1])).toEqual([]);
    expect(gridPhotoIds(g)).toHaveLength(4);
  });

  it('labels round columns and inspections for a train with round columns', () => {
    const [g] = inspectionSheetGrids({ ...data, journeys: [{ ...data.journeys[0], inspection_columns: 2 }] });
    expect(g.head[0].slice(1).map((c) => cellOf(c).content)).toEqual(['Round 1', 'Round 2']);
    expect(cellOf(g.body[1][2]).content).toMatch(/^I1 /);
  });

  it('pieces journeys together from the inspections when the server sends none', () => {
    const sheets = inspectionSheets({ items: data.items.map(({ journey_id, ...r }) => r) });
    expect(sheets).toHaveLength(1);
    expect(sheets[0].days).toEqual([1, 2]);
  });

  it('draws several photos in one PDF cell', async () => {
    const [g] = inspectionSheetGrids(data);
    // 1x1 white JPEG
    const jpeg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';
    const photos = Object.fromEntries(gridPhotoIds(g).map((id) => [id, { data: jpeg, w: 4, h: 3 }]));
    const bytes = await pdfBook([{ ...g, photos }]);
    expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe('%PDF-');
  });
});
