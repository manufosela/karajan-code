import { afterEach, beforeEach, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { watchStageFeed } from '../src/stage-feed.js';
import { laneStates, lastStageState } from '../src/stage-state.js';
import { outgoing } from '../src/room/bridge.js';

const notebook = '# Notebook HU-7: MARKER_TITLE\n\nPanel: tester: codex (default model); coder: claude (default model); reviewer: agy (default model).\n\n## Round 1\n\n### tester: codex (default model)\n\nAgrees: no\n- Use cases: MARKER_ITEM\n';
let dir, notes;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'stage-debate-integration-')); notes = join(dir, '.karajan', 'notebooks'); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('carries each lane’s debate and null when the lane has none', () => {
  const lane = join(dir, '.kj', 'worktrees', 'feature');
  mkdirSync(join(lane, '.karajan', 'notebooks'), { recursive: true });
  writeFileSync(join(lane, '.git'), 'gitdir: MARKER_WORKTREE\n');
  writeFileSync(join(lane, '.karajan', 'notebooks', 'HU-7.md'), notebook);
  expect(lastStageState(dir).debate).toBeNull();
  expect(lastStageState(lane).debate).toMatchObject({ card: 'HU-7', state: 'stopped', turn: null });
  expect(laneStates(dir, { branchOf: () => null }).map((s) => [s.lane, s.debate?.card ?? null])).toEqual([['main', null], ['feature', 'HU-7']]);
});

it('emits notebook and lock additions, changes and removals and ignores unrelated paths', () => {
  let watcher;
  const watch = (path, opts) => { watcher = Object.assign(new EventEmitter(), { opts, close() {} }); return watcher; };
  const sent = [];
  const stop = watchStageFeed(dir, (event) => sent.push(event), { project: 'MARKER_PROJECT', watch, warn: () => {} });
  mkdirSync(notes, { recursive: true });
  const file = join(notes, 'HU-7.md');
  const lock = join(notes, 'HU-7.lock');
  expect([notes, file, lock, join(notes, 'nested', 'x.md'), join(dir, '.karajan', 'other.json')].map((p) => watcher.opts.ignored(p))).toEqual([false, false, false, true, true]);
  writeFileSync(file, notebook);
  watcher.emit('add', file);
  writeFileSync(lock, '');
  watcher.emit('add', lock);
  writeFileSync(file, `${notebook}\nStopped without a contract: MARKER_REASON\n`);
  watcher.emit('change', file);
  rmSync(lock);
  watcher.emit('unlink', lock);
  rmSync(file);
  watcher.emit('unlink', file);
  expect(sent.map((e) => [e.type, e.project, e.debate?.state ?? null])).toEqual([
    ['debate', 'MARKER_PROJECT', 'stopped'], ['debate', 'MARKER_PROJECT', 'debating'], ['debate', 'MARKER_PROJECT', 'stopped'], ['debate', 'MARKER_PROJECT', 'stopped'], ['debate', 'MARKER_PROJECT', null],
  ]);
  stop();
});

it('keeps debate events inside the board room', () => {
  expect(outgoing({ type: 'debate', lane: 'main', debate: { card: 'HU-7', contract: [{ kind: 'security', text: 'MARKER_PRIVATE' }] } }, {})).toBeNull();
});
