// KJC-TSK-1870: the whole life of a gap, as hall.js runs it in frame: it opens, falls due, the row packs
// and there is no gap left; a lane that comes back after that takes its packed slot.
import { describe, expect, it } from 'vitest';

import { GAP_MS, gapDue, gapSince, leaveSlot, packSlots, takeSlot } from '../public/stage/hall-motion.js';

describe('a gap a stored workshop leaves', () => {
  it('closes once due, and the lanes learn their new slots', () => {
    const last = new Map();
    let slots = ['a', 'b', 'c'].reduce((row, lane) => takeSlot(row, last, lane), []);
    slots = leaveSlot(slots, last, 'b');
    const since = gapSince(slots, null, 0);
    expect(gapDue(since, GAP_MS - 1)).toBe(false);
    expect(gapDue(since, GAP_MS)).toBe(true);
    slots = packSlots(slots, last);
    expect(slots).toEqual(['a', 'c']);
    expect(gapSince(slots, since, GAP_MS)).toBeNull();
    expect(last.get('c')).toBe(1);
    expect(takeSlot(slots, last, 'b')).toEqual(['a', 'c', 'b']);
  });
});
