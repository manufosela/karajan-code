// KJC-TSK-1872: the edges of a lane's Sonar lamp the contract leaves out.
import { describe, expect, it } from 'vitest';

import { LIT_MS, sonarLamp, laneSonarLamps } from '../public/stage/traffic-light.js';

const NOW = Date.parse('2026-12-04T22:00:00Z');

describe("a lane's Sonar lamp at its edges", () => {
  it('is off for a check with no time, or an outcome it does not know', () => {
    expect(sonarLamp({ outcome: 'pass' }, NOW)).toBeNull();
    expect(sonarLamp({ outcome: 'odd', at: new Date(NOW).toISOString() }, NOW)).toBeNull();
  });

  it('still shines a result just younger than LIT_MS', () => {
    expect(sonarLamp({ outcome: 'refuse', at: new Date(NOW - LIT_MS + 1).toISOString() }, NOW)).toBe('red');
  });

  it('gives no lamps for no lanes', () => {
    expect(laneSonarLamps([], NOW)).toEqual({});
  });
});
