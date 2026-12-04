// KJC-BUG-0697: a session seen last at the same moment in two lanes stays in the first lane listed.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { laneStates } from '../src/stage-state.js';

let proj;
const host = (dir, at) => {
  mkdirSync(join(dir, '.karajan', 'traces'), { recursive: true });
  const line = { at: `2026-11-21T${at}:00Z`, agent: 'claude', role: 'host', phase: 'open', id: 's1', pid: 42 };
  writeFileSync(join(dir, '.karajan', 'traces', 'agent-activity.jsonl'), `${JSON.stringify(line)}\n`);
};
const worktree = (name) => {
  const dir = join(proj, '.kj', 'worktrees', name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '.git'), 'gitdir: ../../.git/worktrees/x\n');
  return dir;
};
const ids = () => Object.fromEntries(laneStates(proj, {
  now: Date.parse('2026-11-21T12:00:00Z'), nameOf: () => null, waitOf: () => null, alive: () => true,
  branchOf: () => null, readers: { openPr: () => false, merged: () => false },
}).map((s) => [s.lane, s.working.map((w) => w.id)]));

beforeEach(() => {
  proj = mkdtempSync(join(tmpdir(), 'stage-ghost-tie-'));
  mkdirSync(join(proj, '.karajan', 'harness'), { recursive: true });
});
afterEach(() => rmSync(proj, { recursive: true, force: true }));

describe('a session seen last at the same moment in two lanes', () => {
  it('stays only in the first lane listed', () => {
    host(proj, '11:00');
    host(worktree('hu-a'), '11:00');
    expect(ids()).toEqual({ main: ['s1'], 'hu-a': [] });
  });
});
