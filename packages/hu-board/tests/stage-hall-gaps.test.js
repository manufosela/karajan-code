// KJC-TSK-1870 (the maintainer, 2026-12-04): "cuando se mueven/guardan bloques el resto no se redistribuye y
// quedan huecos". A gap a stored workshop leaves stays a while, so a lane that comes back finds its place and
// nobody dances (KJC-TSK-1702); once it has stood empty GAP_MS, the row closes it with the soft slide.
// three.js only loads in the browser, so hall.js and live.js are checked on what they call.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

import { GAP_MS, gapDue, gapSince } from '../public/stage/hall-motion.js';

const hall = readFileSync(new URL('../public/stage/hall.js', import.meta.url), 'utf8');
const live = readFileSync(new URL('../public/stage/live.js', import.meta.url), 'utf8');

describe('how long the row has had a gap', () => {
  it('is about two minutes before a gap closes', () => {
    expect(GAP_MS).toBe(2 * 60 * 1000);
  });

  it('starts counting when a gap opens, keeps its start while there is one, and forgets it once there is none', () => {
    expect(gapSince(['a', 'b'], null, 100)).toBeNull();
    expect(gapSince(['a', null, 'c'], null, 100)).toBe(100);
    expect(gapSince(['a', null, 'c'], 100, 5000)).toBe(100);
    expect(gapSince(['a', 'b', 'c'], 100, 5000)).toBeNull();
  });

  it('is due only once the gap has stood empty GAP_MS', () => {
    expect(gapDue(null, 10 * GAP_MS)).toBe(false);
    expect(gapDue(1000, 1000 + GAP_MS - 1)).toBe(false);
    expect(gapDue(1000, 1000 + GAP_MS)).toBe(true);
  });
});

describe('the hall closes a due gap', () => {
  it('packs its slots in frame once the gap is due and no workshop is on the move, sliding the others', () => {
    expect(hall).toMatch(/gapSince\(/);
    expect(hall).toMatch(/gapDue\(/);
    expect(hall).toMatch(/packSlots\(slots, last\)/);
    expect(hall).toMatch(/relayout\(now\)/);
  });

  it('refits the view when the row got shorter', () => {
    expect(live).toMatch(/if \(hall\.frame\(now\)\) refit\(/);
  });
});
