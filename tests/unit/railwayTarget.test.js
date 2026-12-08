// Train Master's railway feedback number: that many slots on the up train and as many again on the down train.
import { describe, expect, it } from 'vitest';
import { railwaySlots } from '../../src/pages/ops/Feedback.jsx';
import { FEEDBACK_DEFAULTS, feedbackFields } from '../../src/pages/ops/masters/TrainTimetable.jsx';

const none = { done: 0, waiting: 0, pending: [] };
const view = (dirs, days) => ({ dirs, dayFor: (d) => days[d] ?? null, leg: () => undefined });
const shown = (groups) => groups.map((g) => g.slots.map((s) => `F${s.n} ${s.state}`));

describe('railway feedback target', () => {
  it('gives each direction its own slots, numbered through', () => {
    expect(shown(railwaySlots(view([1, 2], { 1: 1 }), { 1: { ...none, done: 1 }, 2: none }, 2)))
      .toEqual([['F1 done', 'F2 open'], ['F3 locked', 'F4 locked']]);
    expect(shown(railwaySlots(view([1], { 1: 1 }), { 1: none, 2: none }, 2))).toEqual([['F1 open', 'F2 open']]);
  });

  it('keeps one up and one down without a number', () => {
    expect(shown(railwaySlots(view([1, 2], { 1: 1 }), { 1: none, 2: none }, 1))).toEqual([['F1 open'], ['F2 locked']]);
  });

  it('is sent by the train form; empty clears it', () => {
    expect(feedbackFields({ ...FEEDBACK_DEFAULTS({}), railway_feedback_target: '2' }).railway_feedback_target).toBe(2);
    expect(feedbackFields(FEEDBACK_DEFAULTS({})).railway_feedback_target).toBeNull();
  });
});
