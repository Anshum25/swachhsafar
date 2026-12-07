// The full journey report (WorkStatements.jsx journeyBookGrids): attendance, inspections, passenger and railway
// feedback and PSI of one journey in one Excel / PDF, in that order.
import { describe, expect, it } from 'vitest';
import { cellOf, pdfBook, xlsxBook } from '../../src/utils/exporters.js';
import { STATEMENT_TABS, journeyBookGrids, journeyQuery } from '../../src/pages/ops/WorkStatements.jsx';
import { gridPhotoIds } from '../../src/utils/reportPhotos.js';
import { journey, book } from '../fixtures/fullJourney.js';

const q = journeyQuery(journey);

describe('full journey report', () => {
  it('is a report tab, and asks for the one journey', () => {
    expect(STATEMENT_TABS).toContain('journey-full');
    expect(q).toEqual({ date_from: '2026-12-03', date_to: '2026-12-04', journey_id: 'j1', train_id: 't1' });
  });

  it('holds every part of the journey, each once', () => {
    const grids = journeyBookGrids(book, q);
    expect(grids.map((g) => g.sheet)).toEqual(['Journey summary', 'Attendance', '18237 03-12-2026', 'Inspections', 'Passenger feedback', 'Railway feedback', 'PSI']);
    const text = JSON.stringify(grids.map((g) => g.body.map((r) => r.map((c) => cellOf(c).content))));
    for (const part of ['Ajeet Kumar Singh', 'Floor cleaned', 'Passenger One', 'Official One']) expect(text).toContain(part);
    // The inspection photo is printed in the photo sheet only, not again in the list.
    expect(grids.flatMap((g) => gridPhotoIds(g)).filter((id) => id === 'm-insp')).toHaveLength(1);
  });

  it('says so when a part has nothing recorded', () => {
    const grids = journeyBookGrids({ ...book, insp: { ...book.insp, items: [], journeys: [] }, railway: [], sheet: { ...book.sheet, rows: [], responses: 0 } }, q);
    const first = (sheet) => cellOf(grids.find((g) => g.sheet === sheet).body[0][0]).content;
    expect(first('Inspections')).toBe('No inspections');
    expect(first('Passenger feedback')).toBe('No feedback on this journey');
    expect(first('Railway feedback')).toBe('No railway feedback on this journey');
  });

  it('makes a PDF and an Excel file', async () => {
    const grids = journeyBookGrids(book, q);
    expect(new TextDecoder().decode((await pdfBook(grids)).subarray(0, 5))).toBe('%PDF-');
    expect(new TextDecoder().decode(xlsxBook(grids).subarray(0, 2))).toBe('PK');
  });
});
