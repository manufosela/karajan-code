// KJC-TSK-1825 (the maintainer, 2026-11-29): the Sentinel notes each test run of a lane in
// .karajan/traces/tests.jsonl, red or green; the stage reads it as a TDD check, so the TDD inspector's
// light turns red when the test is written and green after the code, at that lane's coder desk.
import { EventEmitter } from 'node:events';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { testRunEvent, watchStageFeed } from '../src/stage-feed.js';
import { lastStageState } from '../src/stage-state.js';

const jsonl = (...rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';

let proj;
const traces = (...p) => join(proj, '.karajan', 'traces', ...p);
beforeEach(() => {
  proj = mkdtempSync(join(tmpdir(), 'stage-test-runs-'));
  mkdirSync(traces(), { recursive: true });
});
afterEach(() => rmSync(proj, { recursive: true, force: true }));

describe('a test run as the stage reads it', () => {
  it('a red run is a refused TDD check, a green one a passed one, with only when it was', () => {
    expect(testRunEvent(JSON.stringify({ at: 't1', outcome: 'red', id: 's1' }))).toEqual({ type: 'method-check', at: 't1', piece: 'tdd', outcome: 'refuse' });
    expect(testRunEvent(JSON.stringify({ at: 't2', outcome: 'green', id: 's1' }))).toEqual({ type: 'method-check', at: 't2', piece: 'tdd', outcome: 'pass' });
  });

  it('a line with no time or an unknown outcome is no event', () => {
    for (const raw of ['not json', JSON.stringify({ outcome: 'red' }), JSON.stringify({ at: 't', outcome: 'amber' })]) expect(testRunEvent(raw)).toBeNull();
  });

  it('the stage opens on the newest TDD check, a test run or a kj review', () => {
    writeFileSync(traces('method.jsonl'), jsonl(
      { at: '2026-11-29T10:00:00Z', piece: 'tdd', outcome: 'pass' },
      { at: '2026-11-29T10:03:00Z', piece: 'sonar', outcome: 'pass' },
    ));
    writeFileSync(traces('tests.jsonl'), jsonl({ at: '2026-11-29T10:01:00Z', outcome: 'red', id: 's1' }));
    expect(lastStageState(proj).checks).toEqual({ tdd: { outcome: 'refuse', at: '2026-11-29T10:01:00Z' }, sonar: { outcome: 'pass', at: '2026-11-29T10:03:00Z' } });
    appendFileSync(traces('method.jsonl'), jsonl({ at: '2026-11-29T10:02:00Z', piece: 'tdd', outcome: 'pass' }));
    expect(lastStageState(proj).checks.tdd).toEqual({ outcome: 'pass', at: '2026-11-29T10:02:00Z' });
  });

  it('the live feed sends each new test run as a TDD check of the project', () => {
    let watcher;
    const watch = (paths, opts) => { watcher = Object.assign(new EventEmitter(), { paths, opts, close() {} }); return watcher; };
    const sent = [];
    const stop = watchStageFeed(proj, (ev) => sent.push(ev), { project: 'demo', watch, warn: () => {} });
    appendFileSync(traces('tests.jsonl'), jsonl({ at: 't1', outcome: 'red', id: 's1' }, { at: 't2', outcome: 'green', id: 's1' }));
    watcher.emit('add', traces('tests.jsonl'));
    stop();
    expect(sent.map(({ type, piece, outcome, project }) => ({ type, piece, outcome, project }))).toEqual([
      { type: 'method-check', piece: 'tdd', outcome: 'refuse', project: 'demo' },
      { type: 'method-check', piece: 'tdd', outcome: 'pass', project: 'demo' },
    ]);
  });
});
