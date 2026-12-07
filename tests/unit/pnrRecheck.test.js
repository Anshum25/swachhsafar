import { describe, expect, it } from 'vitest';
import { createOperations } from '../../src/services/operations.js';
import { recheckMessage } from '../../src/utils/pnrRecheck.js';

const answers = (...list) => {
  const sent = [];
  const ops = createOperations({ post: async (path, body) => { sent.push([path, body]); return list.shift(); } });
  return { ops, sent };
};
const r = (checked, valid, remaining, stopped = null) => ({ checked, valid, invalid: checked - valid, remaining, stopped });

describe('Check now: PNRs not confirmed', () => {
  it('asks until none remain and adds up what was found', async () => {
    const { ops, sent } = answers(r(10, 9, 4), r(4, 4, 0));
    const seen = [];
    expect(await ops.passengerFeedback.recheckPnrs('j1', (p) => seen.push(p.checked))).toEqual(r(14, 13, 0));
    expect(sent).toEqual(Array(2).fill(['/feedback/passenger/recheck-pnrs', { journey_id: 'j1' }]));
    expect(seen).toEqual([10, 14]);
  });

  it('stops when the PNR service does not answer or nothing moves', async () => {
    const down = answers(r(2, 2, 5, 'timeout'));
    expect((await down.ops.passengerFeedback.recheckPnrs()).remaining).toBe(5);
    const stuck = answers(r(0, 0, 3), r(0, 0, 3));
    await stuck.ops.passengerFeedback.recheckPnrs();
    expect(stuck.sent).toHaveLength(2);
  });

  it('says what it found', () => {
    expect(recheckMessage(r(3, 2, 0))).toEqual(['success', '3 PNRs checked: 2 valid, 1 not valid.']);
    expect(recheckMessage(r(1, 1, 0))).toEqual(['success', '1 PNR checked: 1 valid.']);
    expect(recheckMessage(r(0, 0, 0))[0]).toBe('info');
    expect(recheckMessage(r(0, 0, 4, 'timeout'))[1]).toMatch(/not answering: 4 still to check/);
  });
});
