// KJC-TSK-1849: the rack follows the hall's count at the end of a fade, so the frame loop re-shows it
// right after hall.frame(now). live.js builds a THREE scene, so the order is pinned on its source.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const live = readFileSync(new URL('../public/stage/live.js', import.meta.url), 'utf8');

describe('live.js rack follows the hall count', () => {
  it('re-shows the rack right after hall.frame(now) in the frame loop', () => {
    const frame = live.indexOf('hall.frame(now);');
    const show = live.indexOf('rack.show(shelf, hall.count());', frame);
    expect(frame).toBeGreaterThan(-1);
    expect(show).toBeGreaterThan(frame);
    expect(live.slice(frame, show).split('\n').length).toBeLessThanOrEqual(2);
  });
});
