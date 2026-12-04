// KJC-BUG-0697 (the maintainer, 2026-12-04): "there are blocks and I do not know why". One session
// (one terminal) was drawn in three lanes at once: the Sentinel writes "open" with the host's pid in
// the lane where the session works, and the lanes it had left kept it open while its pid lived.
// A session works in one lane: it is drawn only in the lane where it was seen last.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { laneStates } from '../src/stage-state.js';

let proj;
const now = Date.parse('2026-11-21T12:00:00Z');
const host = (at, phase, id, extra = {}) => ({ at: `2026-11-21T${at}:00Z`, agent: 'claude', role: 'host', phase, id, ...extra });
const traces = (dir, ...rows) => {
  mkdirSync(join(dir, '.karajan', 'traces'), { recursive: true });
  writeFileSync(join(dir, '.karajan', 'traces', 'agent-activity.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
};
// A git worktree keeps a `.git` FILE that points back to the main repository.
const worktree = (name) => {
  const dir = join(proj, '.kj', 'worktrees', name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '.git'), 'gitdir: ../../.git/worktrees/x\n');
  return dir;
};
const states = () => laneStates(proj, {
  now, nameOf: () => null, waitOf: () => null, alive: () => true,
  branchOf: () => null, readers: { openPr: () => false, merged: () => false },
});
const byLane = (key) => Object.fromEntries(states().map((s) => [s.lane, key(s)]));

beforeEach(() => {
  proj = mkdtempSync(join(tmpdir(), 'stage-ghost-lanes-'));
  mkdirSync(join(proj, '.karajan', 'harness'), { recursive: true });
});
afterEach(() => rmSync(proj, { recursive: true, force: true }));

describe('a session that went through several lanes', () => {
  beforeEach(() => {
    traces(worktree('hu-a'), host('08:00', 'open', 's1', { pid: 42 }), host('08:05', 'start', 's1', { tool: 'Bash' }));
    traces(worktree('hu-b'), host('09:00', 'open', 's1', { pid: 42 }), host('09:05', 'start', 's1', { tool: 'Bash' }));
    traces(worktree('queue'), host('11:00', 'open', 's1', { pid: 42 }), host('11:30', 'end', 's1'));
    traces(proj, host('10:00', 'open', 's2', { pid: 7 }));
  });

  it('is drawn only in the lane where it was seen last; other sessions stay where they are', () => {
    expect(byLane((s) => s.working.map((w) => w.id))).toEqual({ main: ['s2'], 'hu-a': [], 'hu-b': [], queue: ['s1'] });
  });

  it('keeps its seat in that lane as it was, with nothing added', () => {
    expect(states().find((s) => s.lane === 'queue').working).toEqual([{ agent: 'claude', role: 'host', at: '2026-11-21T11:00:00Z', id: 's1', name: null, waiting: 'rest' }]);
  });

  it('leaves the lanes it went through idle', () => {
    expect(byLane((s) => s.state)).toEqual({ main: 'working', 'hu-a': 'idle', 'hu-b': 'idle', queue: 'working' });
  });

  it('moves with the session: a new line in an old lane takes it back there', () => {
    traces(join(proj, '.kj', 'worktrees', 'hu-a'), host('08:00', 'open', 's1', { pid: 42 }), host('11:59', 'start', 's1', { tool: 'Edit' }));
    expect(byLane((s) => s.working.map((w) => w.id))).toEqual({ main: ['s2'], 'hu-a': ['s1'], 'hu-b': [], queue: [] });
  });
});

describe('a lane that does not draw the session', () => {
  // PR #5326 (codex): the Sentinel writes "open" where the session's folder is, and its tools in the lane of the
  // file they touch. A lane whose old lines no longer draw the session does not take it from where it is drawn.
  it('leaves it where it is drawn, however new its lines there', () => {
    traces(proj, host('08:00', 'open', 's1', { pid: 42 }));
    traces(worktree('hu-a'), host('09:00', 'start', 's1', { tool: 'Edit' }), host('09:01', 'end', 's1'));
    expect(byLane((s) => s.working.map((w) => w.id))).toEqual({ main: ['s1'], 'hu-a': [] });
  });
});

describe('what is not a session', () => {
  it('an agent with no session id stays in its lane, whatever the sessions do', () => {
    traces(worktree('hu-a'), host('08:00', 'open', 's1', { pid: 42 }), { at: '2026-11-21T11:58:00Z', agent: 'codex', role: 'coder', phase: 'start' });
    traces(worktree('queue'), host('11:00', 'open', 's1', { pid: 42 }));
    expect(byLane((s) => s.working.map((w) => w.role))).toEqual({ main: [], 'hu-a': ['coder'], queue: ['host'] });
  });
});
