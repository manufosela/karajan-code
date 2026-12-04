// KJC-TSK-1872 (the maintainer, 2026-12-04): "sonar que sea algo como el semáforo que vamos a poner en cada bloque
// para saber que se está revisando y muestre un resultado/color". Each workshop has a Sonar light beside its TDD
// light: blue while its lane's scan runs (KJC-TSK-1871's running line), then green or red for a while, else off.
// three.js only loads in the browser, so the meshes are checked on where they stand and on what hall.js and
// live.js call.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

import { LANE_LIGHT, LIT_MS, RUNNING_MS, SONAR_LIGHT, laneSonarLamps, sonarLamp } from '../public/stage/traffic-light.js';
import { withEvent } from '../public/stage/rest.js';
import { WORKSHOP } from '../public/stage/hall-sizes.js';
import { BELT } from '../public/stage/conveyor.js';

const hall = readFileSync(new URL('../public/stage/hall.js', import.meta.url), 'utf8');
const live = readFileSync(new URL('../public/stage/live.js', import.meta.url), 'utf8');

const NOW = Date.parse('2026-12-04T22:00:00Z');
const ago = (ms) => new Date(NOW - ms).toISOString();
const sonar = (outcome, ms) => ({ outcome, at: ago(ms) });

describe("a lane's Sonar lamp", () => {
  it('is blue while the scan runs, green or red after it, and off once old, skipped or never run', () => {
    expect(sonarLamp(sonar('running', 1000), NOW)).toBe('blue');
    expect(sonarLamp(sonar('running', RUNNING_MS + 1), NOW)).toBeNull();
    expect(sonarLamp(sonar('pass', 1000), NOW)).toBe('green');
    expect(sonarLamp(sonar('refuse', 1000), NOW)).toBe('red');
    expect(sonarLamp(sonar('pass', LIT_MS + 1), NOW)).toBeNull();
    expect(sonarLamp(sonar('skipped', 1000), NOW)).toBeNull();
    expect(sonarLamp(undefined, NOW)).toBeNull();
  });

  it('is given to every lane from its own Sonar check', () => {
    const lanes = [
      { lane: 'main', checks: { sonar: sonar('running', 1000) } },
      { lane: 'a', checks: { sonar: sonar('refuse', 1000), tdd: sonar('pass', 1000) } },
      { lane: 'b', checks: { tdd: sonar('pass', 1000) } },
    ];
    expect(laneSonarLamps(lanes, NOW)).toEqual({ main: 'blue', a: 'red', b: null });
    expect(laneSonarLamps(undefined, NOW)).toEqual({});
  });

  it('follows a live scan of its own lane only', () => {
    const state = { checks: {}, lanes: [{ lane: 'a', checks: {} }, { lane: 'b', checks: {} }] };
    const next = withEvent(state, { type: 'method-check', piece: 'sonar', outcome: 'running', at: ago(0), lane: 'a' });
    expect(laneSonarLamps(next.lanes, NOW)).toEqual({ a: 'blue', b: null });
  });
});

describe('the Sonar light stands in its workshop', () => {
  it('beside the TDD light, on the pad, clear of the belt and the gates strip', () => {
    const { x, z, scale } = SONAR_LIGHT;
    expect(Math.abs(x)).toBeLessThan(WORKSHOP.width / 2);
    expect(Math.abs(x - LANE_LIGHT.x)).toBeGreaterThan(0.4);
    expect(Math.abs(x - LANE_LIGHT.x)).toBeLessThan(1);
    expect(z).toBeGreaterThan(-WORKSHOP.depth / 2 + 0.14);
    expect(z).toBeLessThan(BELT.z - 0.4);
    expect(scale).toBeGreaterThan(0.3);
    expect(scale).toBeLessThan(1);
  });

  it('is built once per workshop and lit by its lane, pulsing with the frame time', () => {
    expect(hall).toMatch(/import \{ createSonarLight \} from '\.\/sonar-light\.js'/);
    expect(hall).toMatch(/lightSonar\(lane, lamp, now\)/);
    expect(live).toMatch(/laneSonarLamps\(/);
    expect(live).toMatch(/hall\.lightSonar\(/);
  });
});
