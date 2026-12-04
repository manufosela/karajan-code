// KJC-TSK-1871: kj review's `running` line of method.jsonl reaches the stage as a check under way: it
// flashes no piece and leaves no ✗ mark; only its result does.
import { describe, expect, it } from 'vitest';

import { methodEvent } from '../src/stage-feed.js';
import { cueFor } from '../public/stage/director.js';
import { marksAt, withMark } from '../public/stage/marks.js';
import { restState } from '../public/stage/rest.js';
import { withVisit } from '../public/stage/piece-visit.js';

const at = '2026-12-04T20:00:00Z';

describe('a Sonar scan that starts', () => {
  it('is a method-check under way', () => {
    expect(methodEvent(JSON.stringify({ at, piece: 'sonar', outcome: 'running' }))).toEqual({ type: 'method-check', at, piece: 'sonar', outcome: 'running' });
    expect(methodEvent(JSON.stringify({ at, piece: 'sonar', outcome: 'maybe' }))).toBeNull();
  });

  it('flashes no piece and leaves no mark; its result still does', () => {
    const running = { type: 'method-check', piece: 'sonar', outcome: 'running', lane: 'a' };
    expect(cueFor(running)).toBeNull();
    expect(marksAt(withMark([], running, 0), 0)).toEqual([]);
    const passed = { type: 'method-check', piece: 'sonar', outcome: 'pass', lane: 'a' };
    expect(marksAt(withMark([], passed, 0), 0)).toHaveLength(1);
  });

  it('reads a scan that could not run as skipped: no flash, no mark, no light, and the line says so', () => {
    expect(methodEvent(JSON.stringify({ at, piece: 'sonar', outcome: 'skipped' }))).toEqual({ type: 'method-check', at, piece: 'sonar', outcome: 'skipped' });
    const skipped = { type: 'method-check', piece: 'sonar', outcome: 'skipped', lane: 'a' };
    expect(cueFor(skipped)).toBeNull();
    expect(marksAt(withMark([], skipped, 0), 0)).toEqual([]);
    expect(withVisit({}, skipped, 0)).toEqual({}); // PR #5368: nor a visit that ends shaking its head
    const rest = restState({ checks: { sonar: { outcome: 'skipped', at } } }, Date.parse(at));
    expect(rest.lights.sonar).toBeUndefined();
    expect(rest.lines).toContain('SonarQube: skipped, just now');
  });

  it('lights no piece as refused while it runs, and says it runs', () => {
    const now = Date.parse(at);
    const rest = restState({ checks: { sonar: { outcome: 'running', at } } }, now);
    expect(rest.lights.sonar).toBeUndefined();
    expect(rest.lines).toContain('SonarQube: running, just now');
  });
});
