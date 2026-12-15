// The bedroll issue / return statement grid: one block per journey, a row per coach, issue / return / missing
// columns per item, a TOTAL row, and the month in the title when the period is a whole month.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/app/session.jsx', () => ({ useResource: () => ({}), useSession: () => ({}) }));
vi.mock('../../src/app/Layout.jsx', () => ({ useNotify: () => () => {} }));

const { inventoryGrid } = await import('../../src/pages/ops/WorkStatements.jsx');

const data = {
  train: { id: 't', train_no: '19483', name: 'Adi Shc Exp' },
  items: [{ item_id: 'a', name: 'Blanket' }, { item_id: 'b', name: 'Bedsheet' }],
  journeys: [{
    journey_id: 'j', journey_date: '2026-12-01', train: '19483 - 19484', train_name: 'Adi Shc Exp', days: 4,
    coaches: [
      { coach_code: 'A1', staff: ['Ravi (E1)'], issued: { a: 10, b: 20 }, returned: { a: 8, b: 20 } },
      { coach_code: 'A2', staff: [], issued: {}, returned: {} },
    ],
  }],
};

describe('inventoryGrid', () => {
  it('lays the statement out like the paper report', () => {
    const g = inventoryGrid(data, { date_from: '2026-12-01', date_to: '2026-12-31' });
    expect(g.title).toBe('BEDROLL ITEM ISSUE / RETURN REPORT FOR THE MONTH - Dec-2026 FOR TRAIN NO - 19483/19484 - Adi Shc Exp');
    expect(g.head[0].map((c) => c.content)).toEqual(['Date', 'Train No', 'Days', 'Coach No', 'ACCA STAFF',
      'Bedroll Items Issue', 'Bedroll Items Return', 'Bedroll Items Missing']);
    expect(g.head[1]).toEqual(['Blanket', 'Bedsheet', 'Blanket', 'Bedsheet', 'Blanket', 'Bedsheet']);
    expect(g.body[0].slice(0, 3).map((c) => c.content)).toEqual(['01-Dec-2026', '19483 - 19484', 4]);
    expect(g.body[0].slice(3)).toEqual(['A1', 'Ravi (E1)', 10, 20, 8, 20, 2, 0]);
    expect(g.body[1]).toEqual(['A2', '', 0, 0, 0, 0, 0, 0]);
    expect(g.body[2].map((c) => c.content)).toEqual(['TOTAL', 10, 20, 8, 20, 2, 0]);
  });

  it('names the period when it is not a whole month, and ALL TRAINS without a train', () => {
    const g = inventoryGrid({ ...data, train: null }, { date_from: '2026-11-15', date_to: '2026-12-15' });
    expect(g.title).toBe('BEDROLL ITEM ISSUE / RETURN REPORT FOR THE PERIOD 15-Nov-2026 to 15-Dec-2026 FOR TRAIN NO - ALL TRAINS');
  });
});
