// The full journey report (WorkStatements.jsx journeyBookGrids): attendance, inspections, passenger and railway
// feedback of one journey in one Excel / PDF, in that order. No PSI statement.
import { describe, expect, it } from 'vitest';
import { REPORTS } from '../../src/app/reportRights.js';
import { cellOf, pdfBook, place, xlsxBook } from '../../src/utils/exporters.js';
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
    expect(grids.map((g) => g.sheet)).toEqual(['Journey summary', 'Attendance', '18237 03-12-2026', 'Inspections', 'Passenger feedback', 'Railway feedback']);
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

  it('is A4 portrait on every page of the PDF, without the summary', async () => {
    // Enough of everything to run over several pages, and more feedbacks than fit side by side.
    const many = (n, f) => Array.from({ length: n }, (_, i) => f(i));
    const e = book.sheet.rows[0].days[1][0];
    const long = {
      ...book,
      insp: { ...book.insp, items: many(60, (i) => ({ ...book.insp.items[0], id: `i${i}`, coach_code: `B${i}` })) },
      sheet: { ...book.sheet, days: 6, rows: many(30, (i) => ({ ...book.sheet.rows[0], coach_code: `B${i}`, days: { 1: [e], 6: [e] } })) },
    };
    const grids = journeyBookGrids(long, q, 'pdf');
    // Inspections as their photo sheet only, and each section on a new page (a section's second part follows on).
    expect(grids.map((g) => g.sheet)).toEqual(['Attendance', '18237 03-12-2026', 'Passenger feedback', 'Passenger feedback', 'Railway feedback']);
    expect(grids.map((g) => !!g.pdf.follow)).toEqual([false, false, false, true, false]);
    expect(grids.every((g) => g.pdf.orientation === 'portrait')).toBe(true);
    for (const g of grids) expect(g.pdf.columnWidths).toHaveLength(Math.max(...place(g.head).map((p) => p.c + p.cs)));
    const boxes = new TextDecoder('latin1').decode(await pdfBook(grids)).match(/\/MediaBox \[[^\]]*\]/g);
    expect(boxes.length).toBeGreaterThan(5);
    expect(new Set(boxes).size).toBe(1);
    expect(boxes[0]).toMatch(/\[0 0 595\.\d+ 841\.\d+\]/);
  });

  it('is the first report', () => expect(REPORTS[0].value).toBe('journey-full'));

  it('says so in the PDF when there are no inspections', () => {
    const grids = journeyBookGrids({ ...book, insp: { ...book.insp, items: [], journeys: [] } }, q, 'pdf');
    expect(cellOf(grids.find((g) => g.sheet === 'Inspections').body[0][0]).content).toBe('No inspections');
  });

  it('makes a PDF and an Excel file', async () => {
    const grids = journeyBookGrids(book, q);
    expect(new TextDecoder().decode((await pdfBook(journeyBookGrids(book, q, 'pdf'))).subarray(0, 5))).toBe('%PDF-');
    expect(new TextDecoder().decode(xlsxBook(grids).subarray(0, 2))).toBe('PK');
  });
});
