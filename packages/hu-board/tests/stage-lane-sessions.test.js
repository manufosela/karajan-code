// KJC-TSK-1865 (the maintainer, 2026-12-04): "when new blocks appear I don't know which session they are
// from, nor whose". Each block's plate says the sessions in it under the lane's name: the session's name
// and its Claude account while it works, the session's name and what it waits for otherwise; a
// teammate's lane keeps its owner. Agents that are not sessions (kj code, subagents) name nobody.
import { describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { withAccounts } from '../src/session-accounts.js';
import { watchStageFeed } from '../src/stage-feed.js';
import { laneStatuses, statusLine } from '../public/stage/lane-status.js';

const host = (id, extra = {}) => ({ role: 'host', agent: 'claude', lane: 'l', id, ...extra });
const lineOf = (working, lane = { lane: 'l', branch: { upstream: null, gone: false, ahead: 1 } }) =>
  statusLine(laneStatuses(['l'], { lanes: [lane], working, cards: [] }, new Map()).get('l'));

describe('the plate of a lane with a session', () => {
  it('names the session and its account while it works', () => {
    expect(lineOf([host('s1', { name: 'KJ-LANDING', account: 'claude-tribbu' })])).toBe('KJ-LANDING · claude-tribbu');
  });
  it('names the first session, how many more, and every account once', () => {
    const working = [host('s1', { name: 'KJ-LANDING', account: 'claude' }), host('s2', { name: 'KJ2', account: 'claude-tribbu' }), host('s3', { name: 'X', account: 'claude' })];
    expect(lineOf(working)).toBe('KJ-LANDING +2 · claude, claude-tribbu');
  });
  it('says only what it knows: the account of a session with no name, nothing for one with neither', () => {
    expect(lineOf([host('s1', { account: 'claude' })])).toBe('claude');
    expect(lineOf([host('s1')])).toBe('');
  });
  it('counts a session once, though the board lists it and the scene has its robot at work', () => {
    const listed = host('s1', { name: 'KJ-LANDING', account: 'claude' });
    const status = laneStatuses(['l'], { lanes: [{ lane: 'l', branch: { upstream: null, gone: false, ahead: 1 } }], working: [listed], cards: [] }, new Map(), [host('s1')]).get('l');
    expect(statusLine(status)).toBe('KJ-LANDING · claude');
  });
  it('counts no agent that is not a session', () => {
    expect(lineOf([host('s1', { name: 'KJ-STAGE', account: 'claude' }), { role: 'coder', agent: 'claude', lane: 'l' }, { role: 'subagent', agent: 'claude', lane: 'l', id: 'sub' }]))
      .toBe('KJ-STAGE · claude');
  });
  it('says what the session waits for, by its name', () => {
    expect(lineOf([host('s1', { name: 'KJ-LANDING', account: 'claude', waiting: 'person' })])).toBe('KJ-LANDING waits for you');
    expect(lineOf([host('s1', { name: 'KJ-LANDING', waiting: 'rest' })])).toBe('KJ-LANDING rests');
    expect(lineOf([host('s1', { name: 'KJ-LANDING', waiting: 'done' })])).toBe('KJ-LANDING is done');
  });
  it('never hides a pending handoff behind a resting session (PR #5330)', () => {
    const status = laneStatuses(['l'], { lanes: [{ lane: 'l', branch: null }], working: [host('s1', { name: 'KJ-LANDING', waiting: 'rest' })], cards: [] }, new Map([['l', 1]])).get('l');
    expect(statusLine(status)).toBe('waits for you: 1 handoff');
  });
});

describe('the plate of a lane with no session', () => {
  it('says what it said before', () => {
    expect(lineOf([])).toBe('idle: no activity');
    expect(lineOf([{ role: 'coder', agent: 'claude', lane: 'l' }])).toBe('');
    expect(statusLine({ state: 'working', why: null })).toBe('');
  });
  it('keeps a teammate\'s owner', () => {
    expect(lineOf([], { lane: 'l', remote: true, owner: 'jorgecasar', title: 'three', remoteWorking: true })).toBe('@jorgecasar');
  });
});

describe('the live feed', () => {
  // PR review: the scene replaces a host with each live event, so the event carries the account too.
  it('gives each session\'s live event its Claude account, and nothing to anyone else', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stage-lane-sessions-'));
    mkdirSync(join(dir, '.karajan', 'traces'), { recursive: true });
    let watcher;
    const watch = () => { watcher = Object.assign(new EventEmitter(), { close() {} }); return watcher; };
    const sent = [];
    const stop = watchStageFeed(dir, (ev) => sent.push(ev), { project: 'demo', watch, warn: () => {}, accountOf: (id) => (id === 's1' ? 'claude-tribbu' : null) });
    const file = join(dir, '.karajan', 'traces', 'agent-activity.jsonl');
    appendFileSync(file, [host('s1', { at: 't1', phase: 'start' }), host('s2', { at: 't2', phase: 'start' }), { at: 't3', agent: 'codex', role: 'coder', phase: 'start' }].map((l) => `${JSON.stringify(l)}\n`).join(''));
    watcher.emit('add', file);
    stop();
    rmSync(dir, { recursive: true, force: true });
    expect(sent.map((e) => [e.id ?? e.role, e.account])).toEqual([['s1', 'claude-tribbu'], ['s2', undefined], ['coder', undefined]]);
  });
});

describe('withAccounts', () => {
  it('gives each session of every lane its Claude account, and nothing to anyone else', () => {
    const lanes = [
      { lane: 'main', working: [{ role: 'host', id: 's1' }, { role: 'host', id: 'unknown' }] },
      { lane: 'kj-stage', working: [{ role: 'coder', agent: 'claude' }, { role: 'host', id: 's2', name: 'KJ-STAGE' }] },
    ];
    expect(withAccounts(lanes, new Map([['s1', 'claude'], ['s2', 'claude-tribbu2']]))).toEqual([
      { lane: 'main', working: [{ role: 'host', id: 's1', account: 'claude' }, { role: 'host', id: 'unknown' }] },
      { lane: 'kj-stage', working: [{ role: 'coder', agent: 'claude' }, { role: 'host', id: 's2', name: 'KJ-STAGE', account: 'claude-tribbu2' }] },
    ]);
  });
  it('leaves a lane with no one at work as it is', () => {
    expect(withAccounts([{ lane: 'main' }], new Map())).toEqual([{ lane: 'main' }]);
  });
});
