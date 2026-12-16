// What the two trains of a round trip are called. Train Master > "Originating train is Down" (trains.outbound_down,
// on by default) calls the going (originating) train Down and its return train Up; switched off, the going train
// is Up and the return Down. Only the words change: data still keeps the going train as direction 1 / leg 'up'.
// A journey or train from an older server or cache, without the field, counts as Down.

export const outboundDown = (j) => j?.outbound_down !== false;

// "Up" / "Down" for the going train (back = false) or the return train (back = true).
export const legName = (j, back) => (outboundDown(j) !== !!back ? 'Down' : 'Up');

// The arrow and colour that go with the name: Up is green ↑, Down orange ↓, whichever train it is.
export const legHead = (j, back) => (legName(j, back) === 'Up'
  ? { name: 'Up', arrow: '↑', tone: 'text-emerald-600' }
  : { name: 'Down', arrow: '↓', tone: 'text-orange-600' });

// Feedback directions: 1 the going train, 2 the return train, 3 both (the day the train turns round).
export function directionName(j, d) {
  if (d === 1) return legName(j, false);
  if (d === 2) return legName(j, true);
  if (d === 3) return outboundDown(j) ? 'Down + up' : 'Up + down';
  return null;
}
