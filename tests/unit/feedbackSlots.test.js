import { describe, expect, it } from 'vitest';
import { railwayStatus, slotStates, tally } from '../../src/pages/ops/Feedback.jsx';

const UP = 1;
const DOWN = 2;
// A 5-day trip: Up on days 1-3, Down on days 3-5 (day 3 runs both).
const dirOf = (d) => (d < 3 ? UP : d === 3 ? 3 : DOWN);
const fb = (id, journey_day, over = {}) => ({ id, journey_day, coach_code: 'A1', status: 'completed', pnr_status: 'valid', device_timestamp: `2026-12-0${journey_day}T0${id}:00:00Z`, ...over });
const confirmed = (f) => f.status === 'completed' && f.repnr_check !== 0;
const states = (items, canOpen = true) => {
  const t = tally(items, dirOf, 2, (f) => f.coach_code, confirmed).get('A1');
  return [slotStates(t[UP], 2, canOpen), slotStates(t[DOWN], 2, canOpen)];
};

describe('the feedback places of a coach', () => {
  it('shows a feedback saved while PNR fetching was off in yellow, after the confirmed ones and before drafts', () => {
    const off = { pnr_status: 'not_required', repnr_check: 0 };
    expect(states([fb(1, 1, off), fb(2, 1)])).toEqual([['done', 'unchecked'], ['open', 'open']]);
    expect(states([fb(1, 1, { status: 'draft' }), fb(2, 2, off)])[0]).toEqual(['unchecked', 'waiting']);
  });

  it('keeps the records of the done places, so a railway F1 / F2 can open its own', () => {
    const t = tally([fb(2, 4), fb(1, 1)], dirOf, 1, () => 'all', () => true).get('all');
    expect([t[UP].taken, t[DOWN].taken].map((l) => l.map((f) => f.id))).toEqual([[1], [2]]);
  });

  it('turns it green once its PNR is checked', () => {
    expect(states([fb(1, 1, { repnr_check: 1 })])[0]).toEqual(['done', 'open']);
  });

  it('fills Up first on the day both trains run, unless the ticket names the train', () => {
    expect(states([fb(1, 3), fb(2, 3), fb(3, 3)])).toEqual([['done', 'done'], ['done', 'open']]);
    expect(states([fb(1, 3, { direction: DOWN })])).toEqual([['open', 'open'], ['done', 'open']]);
  });
});

describe('the status of a railway feedback', () => {
  it('reads a row straight from the server as synced, so a voided one gives its place back', () => {
    expect(railwayStatus({ verification_status: 'verified' }).key).toBe('verified');
    expect(railwayStatus({ verification_status: 'rejected' }).key).toBe('rejected');
    expect(railwayStatus({ verification_status: 'verified', sync_status: 'pending' }).key).toBe('not_synced');
  });
});
