// KJC-TSK-1868 (the maintainer, 2026-12-04): "cada bloque tenga su semáforo de tdd y se encienda el color
// que corresponda cuando se haga tdd". Each lane's workshop has its own TDD traffic light, lit by that
// lane's own test runs; no robot carries it. three.js only loads in the browser, so the meshes are
// checked on the sizes they are placed with and on what hall.js and live.js call.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

import { LANE_LIGHT, RUNNING_MS, laneLamps } from '../public/stage/traffic-light.js';
import { withEvent } from '../public/stage/rest.js';
import { WORKSHOP } from '../public/stage/hall-sizes.js';
import { BELT } from '../public/stage/conveyor.js';

const hall = readFileSync(new URL('../public/stage/hall.js', import.meta.url), 'utf8');
const live = readFileSync(new URL('../public/stage/live.js', import.meta.url), 'utf8');

const NOW = Date.parse('2026-12-04T12:00:00Z');
const ago = (ms) => new Date(NOW - ms).toISOString();
const tdd = (outcome, ms) => ({ checks: { tdd: { outcome, at: ago(ms) } } });

describe('each lane lights its own TDD traffic light', () => {
  it('gives every lane the lamp of its own last test run, and null to one without', () => {
    const lanes = [
      { lane: 'main', ...tdd('running', 1000) },
      { lane: 'red-one', ...tdd('refuse', 60_000) },
      { lane: 'green-one', ...tdd('pass', 60_000) },
      { lane: 'old-one', ...tdd('pass', 60 * 60_000) },
      { lane: 'quiet', checks: { sonar: { outcome: 'pass', at: ago(1000) } } },
      { lane: 'bare' },
    ];
    expect(laneLamps(lanes, NOW)).toEqual({ main: 'amber', 'red-one': 'red', 'green-one': 'green', 'old-one': null, quiet: null, bare: null });
  });

  it('puts out a run that never said its end, as the single light did', () => {
    expect(laneLamps([{ lane: 'a', ...tdd('running', RUNNING_MS + 1) }], NOW)).toEqual({ a: null });
    expect(laneLamps(undefined, NOW)).toEqual({});
  });
});

describe('a live test run reaches only its own lane', () => {
  const state = { checks: {}, lanes: [{ lane: 'a', checks: {} }, { lane: 'b', ...tdd('pass', 1000) }] };

  it('sets the check on the lane it came from and leaves the others as they were', () => {
    const at = ago(0);
    const next = withEvent(state, { type: 'method-check', piece: 'tdd', outcome: 'running', at, lane: 'a' });
    expect(next.lanes.find((l) => l.lane === 'a').checks.tdd).toEqual({ outcome: 'running', at });
    expect(next.lanes.find((l) => l.lane === 'b')).toBe(state.lanes[1]);
    expect(laneLamps(next.lanes, NOW)).toEqual({ a: 'amber', b: 'green' });
  });

  it('adds a lane it had not seen, and an event with no lane is the main checkout', () => {
    const at = ago(0);
    const seen = withEvent(state, { type: 'method-check', piece: 'tdd', outcome: 'refuse', at, lane: 'c' });
    expect(seen.lanes.find((l) => l.lane === 'c').checks.tdd).toEqual({ outcome: 'refuse', at });
    const main = withEvent(state, { type: 'method-check', piece: 'tdd', outcome: 'pass', at });
    expect(main.lanes.find((l) => l.lane === 'main').checks.tdd).toEqual({ outcome: 'pass', at });
  });

  it('starts the lanes of a state that had none yet', () => {
    const at = ago(0);
    const next = withEvent({ checks: {} }, { type: 'method-check', piece: 'tdd', outcome: 'running', at, lane: 'a' });
    expect(next.lanes).toEqual([{ lane: 'a', checks: { tdd: { outcome: 'running', at } } }]);
  });
});

describe('the light stands in its workshop', () => {
  it('sits on the pad, at the back, clear of the belt and the git gates strip', () => {
    const { x, z, scale } = LANE_LIGHT;
    expect(Math.abs(x)).toBeLessThan(WORKSHOP.width / 2);
    expect(z).toBeLessThan(0);
    expect(z).toBeGreaterThan(-WORKSHOP.depth / 2 + 0.14);
    expect(z).toBeLessThan(BELT.z - 0.4);
    expect(scale).toBeGreaterThan(0.3);
    expect(scale).toBeLessThan(1);
  });

  it('is the TDD traffic light post, built once per workshop and lit by its lane', () => {
    expect(hall).toMatch(/import \{ createTrafficLightPost \} from '\.\/traffic-light-post\.js'/);
    expect(hall).toMatch(/lightTdd\(lane, lamp\)/);
    expect(live).toMatch(/laneLamps\(/);
    expect(live).toMatch(/hall\.lightTdd\(/);
  });
});
