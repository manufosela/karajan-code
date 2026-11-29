// KJC-TSK-1853 (the maintainer, 2026-11-29): "si es un semáforo, son rojo, ámbar y verde y debería
// estar apagado". Chosen: amber while the tests run, then green or red for a few minutes, then off.
import { describe, expect, it } from 'vitest';

import { LIT_MS, RUNNING_MS, lampLevels, tddLamp } from '../public/stage/traffic-light.js';
import { restState } from '../public/stage/rest.js';
import { costumeOfPiece } from '../public/stage/piece-costumes.js';
import { testRunEvent } from '../src/stage-feed.js';

const at = '2026-11-29T12:00:00.000Z';
const t0 = Date.parse(at);

describe('the TDD traffic light', () => {
  it('a test run that starts is a running check of TDD', () => {
    expect(testRunEvent(JSON.stringify({ at, outcome: 'running' }))).toEqual({ type: 'method-check', at, piece: 'tdd', outcome: 'running' });
  });

  it('is off with no run, amber while it runs, green or red for a while after it, then off again', () => {
    expect(tddLamp(undefined, t0)).toBeNull();
    expect(tddLamp({ outcome: 'running', at }, t0 + 1000)).toBe('amber');
    expect(tddLamp({ outcome: 'running', at }, t0 + RUNNING_MS + 1)).toBeNull();
    expect(tddLamp({ outcome: 'pass', at }, t0 + 1000)).toBe('green');
    expect(tddLamp({ outcome: 'refuse', at }, t0 + 1000)).toBe('red');
    expect(tddLamp({ outcome: 'pass', at }, t0 + LIT_MS + 1)).toBeNull();
    expect(tddLamp({ outcome: 'refuse', at }, t0 + LIT_MS + 1)).toBeNull();
    expect(LIT_MS).toBeGreaterThanOrEqual(60_000);
  });

  it('lights one lamp of three at a time', () => {
    expect(lampLevels('red')).toEqual({ red: 1, amber: 0, green: 0 });
    expect(lampLevels('amber')).toEqual({ red: 0, amber: 1, green: 0 });
    expect(lampLevels('green')).toEqual({ red: 0, amber: 0, green: 1 });
    expect(lampLevels(null)).toEqual({ red: 0, amber: 0, green: 0 });
  });

  it('the status says the run under way, and the piece is dark once its light is over', () => {
    const running = restState({ checks: { tdd: { outcome: 'running', at } } }, t0 + 1000);
    expect(running.lines.some((line) => line.startsWith('TDD: running'))).toBe(true);
    const old = restState({ checks: { tdd: { outcome: 'pass', at } } }, t0 + LIT_MS + 1);
    expect(old.lights.tdd ?? { gold: 0, red: 0 }).toMatchObject({ gold: 0, red: 0 });
  });

  it('the inspector wears no vest stripes that look like lamps: only the traffic light', () => {
    expect(costumeOfPiece('tdd').parts).toEqual(['trafficlight']);
  });
});
