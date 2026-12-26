// KJC-TSK-1552 (ADR 0054, slice 4a; decided by the maintainer on 2026-11-12): while an agent works
// on a HU in progress, the board posts a status on the HU's issue at most once an hour, and a
// stopped status once when its lane stops.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let execHandler = null;
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal();
  const wrapped = (...args) => {
    if (!execHandler) return actual.execFile(...args);
    const cb = typeof args.at(-1) === 'function' ? args.at(-1) : null;
    const [file, argv, opts] = args;
    Promise.resolve().then(() => execHandler(file, argv, opts)).then(
      (res) => cb?.(null, res.stdout ?? '', res.stderr ?? ''),
      (err) => cb?.(err),
    );
  };
  wrapped[promisify.custom] = (file, argv, opts) => (
    execHandler ? execHandler(file, argv, opts) : promisify(actual.execFile)(file, argv, opts)
  );
  return { ...actual, execFile: wrapped };
});

import { STATUS_EVERY_MS, beatStatus, statusPosts } from '../src/link-status.js';
import { newestStatus } from '../src/team-status.js';

const HOUR = STATUS_EVERY_MS;
const lanes = [
  { lane: 'main', working: [] },
  { lane: 'a', working: [{ role: 'host' }] },
  { lane: 'b', working: [] },
];
const cards = [
  { id: 'HU-10', status: 'running', lane: 'a' },
  { id: 'HU-11', status: 'done', lane: 'a' },
  { id: 'HU-20', status: 'running', lane: 'b' },
  { id: 'PRJ-1', status: 'running', lane: 'a' },
];

describe('statusPosts', () => {
  it('posts working on each shared HU in progress of a lane at work, and nothing else', () => {
    expect(statusPosts(lanes, cards, {}, 0).posts).toEqual([{ id: 'HU-10', issue: 10, state: 'working' }]);
  });

  it('posts working again only an hour after the last one', () => {
    const last = { 'HU-10': { state: 'working', at: 0 } };
    expect(statusPosts(lanes, cards, last, HOUR - 1).posts).toEqual([]);
    expect(statusPosts(lanes, cards, last, HOUR).posts).toEqual([{ id: 'HU-10', issue: 10, state: 'working' }]);
  });

  it('posts stopped once when a HU it said was worked on is no longer, and then nothing', () => {
    const quiet = lanes.map((l) => ({ ...l, working: [] }));
    const { posts, next } = statusPosts(quiet, cards, { 'HU-10': { state: 'working', at: 0 } }, 5);
    expect(posts).toEqual([{ id: 'HU-10', issue: 10, state: 'stopped' }]);
    expect(statusPosts(quiet, cards, next, 10).posts).toEqual([]);
  });
});

describe('beatStatus', () => {
  let dir;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'link-status-')); });
  afterEach(() => {
    execHandler = null;
    rmSync(dir, { recursive: true, force: true });
  });

  it('sends each post through kj link and records only the ones that went out', async () => {
    const sent = [];
    const send = async (cwd, post) => { sent.push([cwd, post.issue, post.state]); if (post.issue === 20) throw new Error('no network'); };
    const both = [{ lane: 'a', working: [{ role: 'host' }] }, { lane: 'b', working: [{ role: 'host' }] }];
    const warned = [];
    await beatStatus(dir, { lanesOf: () => both.map((l) => ({ ...l, cards: cards.filter((c) => c.lane === l.lane) })), send, now: () => 7, log: { warn: (m) => warned.push(m) } });
    expect(sent).toEqual([[dir, 10, 'working'], [dir, 20, 'working']]);
    expect(warned).toHaveLength(1);
    const record = JSON.parse(readFileSync(join(dir, '.karajan', 'link-status.json'), 'utf8'));
    expect(record).toEqual({ 'HU-10': { state: 'working', at: 7 } });
  });

  const CARD_AT = '2026-11-10T10:00:00Z';
  const CACHE_AT = '2026-11-11T10:00:00Z';
  const AFTER_CACHE_AT = '2026-11-11T12:00:00Z';
  const NOW = Date.parse('2026-11-11T12:05:00Z');
  const writeCache = (hus, updatedAt = CACHE_AT) => {
    mkdirSync(join(dir, '.karajan'), { recursive: true });
    writeFileSync(join(dir, '.karajan', 'board-cache.json'), JSON.stringify({ hus, updatedAt, queue: [] }));
  };
  const laneAt = (at) => () => [{ lane: 'a', working: [{ role: 'host' }], cards: [{ id: 'HU-10', status: 'running', lane: 'a', at }] }];

  it('posts no working status when a newer board copy does not list the card (HU-6129)', async () => {
    writeCache([{ short_id: 'HU-99', status: 'running' }]);
    const sent = [];
    await beatStatus(dir, { lanesOf: laneAt(CARD_AT), send: async (cwd, p) => { sent.push([cwd, p.issue, p.state]); }, now: () => NOW });
    expect(sent).toEqual([]);
  });

  it('posts one stopped status and nothing after when a worked-on card drops off a newer copy (HU-6129)', async () => {
    writeCache([{ short_id: 'HU-99', status: 'running' }]);
    writeFileSync(join(dir, '.karajan', 'link-status.json'), JSON.stringify({ 'HU-10': { state: 'working', at: NOW - HOUR } }));
    const sent = [];
    const send = async (cwd, p) => { sent.push([cwd, p.issue, p.state]); };
    await beatStatus(dir, { lanesOf: laneAt(CARD_AT), send, now: () => NOW });
    await beatStatus(dir, { lanesOf: laneAt(CARD_AT), send, now: () => NOW + 5 * 60 * 1000 });
    expect(sent).toEqual([[dir, 10, 'stopped']]);
  });

  it('posts working when the card line is newer than the board copy (HU-6129)', async () => {
    writeCache([{ short_id: 'HU-99', status: 'running' }]);
    const sent = [];
    await beatStatus(dir, { lanesOf: laneAt(AFTER_CACHE_AT), send: async (cwd, p) => { sent.push([cwd, p.issue, p.state]); }, now: () => NOW });
    expect(sent).toEqual([[dir, 10, 'working']]);
  });

  it('posts working when the project has no board copy (HU-6129)', async () => {
    const sent = [];
    await beatStatus(dir, { lanesOf: laneAt(CARD_AT), send: async (cwd, p) => { sent.push([cwd, p.issue, p.state]); }, now: () => NOW });
    expect(sent).toEqual([[dir, 10, 'working']]);
  });

  it('posts working and repeats after an hour when a newer copy lists the card as running (HU-6129)', async () => {
    writeCache([{ short_id: 'HU-10', status: 'running' }]);
    const sent = [];
    const send = async (cwd, p) => { sent.push([cwd, p.issue, p.state]); };
    await beatStatus(dir, { lanesOf: laneAt(CARD_AT), send, now: () => NOW });
    await beatStatus(dir, { lanesOf: laneAt(CARD_AT), send, now: () => NOW + HOUR - 1 });
    await beatStatus(dir, { lanesOf: laneAt(CARD_AT), send, now: () => NOW + HOUR });
    expect(sent).toEqual([[dir, 10, 'working'], [dir, 10, 'working']]);
  });

  it('posts nothing through real laneStates when cards.jsonl is older than a copy omitting the card (HU-6129)', async () => {
    const tNow = Date.now();
    mkdirSync(join(dir, '.karajan', 'traces'), { recursive: true });
    writeCache([{ short_id: 'HU-99', status: 'running' }], new Date(tNow - 30 * 60 * 1000).toISOString());
    writeFileSync(join(dir, '.karajan', 'traces', 'cards.jsonl'), `${JSON.stringify({ at: new Date(tNow - 2 * HOUR).toISOString(), action: 'move', id: 'HU-10', status: 'running' })}\n`);
    writeFileSync(join(dir, '.karajan', 'traces', 'agent-activity.jsonl'), `${JSON.stringify({ at: new Date(tNow - 60_000).toISOString(), agent: 'claude', role: 'host', phase: 'start', id: 's1', tool: 'Bash' })}\n`);
    const sent = [];
    await beatStatus(dir, { send: async (cwd, p) => { sent.push([cwd, p.issue, p.state]); }, now: () => tNow });
    expect(sent).toEqual([]);
  });

  const flagOf = (argv, name) => {
    const i = argv.indexOf(name);
    if (i >= 0) return argv[i + 1];
    const eq = argv.find((a) => a.startsWith(`${name}=`));
    return eq ? eq.slice(name.length + 1) : undefined;
  };
  const workingLane = (id = 'HU-10') => () => [{ lane: 'a', working: [{ role: 'host' }], cards: [{ id, status: 'running', lane: 'a' }] }];
  const quietLane = (id = 'HU-10') => () => [{ lane: 'a', working: [], cards: [{ id, status: 'running', lane: 'a' }] }];
  const twoLanes = () => [
    { lane: 'a', working: [{ role: 'host' }], cards: [{ id: 'HU-10', status: 'running', lane: 'a' }] },
    { lane: 'b', working: [{ role: 'host' }], cards: [{ id: 'HU-20', status: 'running', lane: 'b' }] },
  ];

  it('posts on the first status, then edits the same comment an hour later, on stop, and on a new start (HU-6148)', async () => {
    const calls = [];
    execHandler = async (_file, argv) => {
      calls.push(argv);
      const edit = flagOf(argv, '--edit');
      return { stdout: edit ? `edited message ${edit}\n` : 'posted message 101\n', stderr: '' };
    };
    const t0 = Date.parse('2026-11-12T10:00:00Z');
    await beatStatus(dir, { lanesOf: workingLane(), now: () => t0 });
    await beatStatus(dir, { lanesOf: workingLane(), now: () => t0 + HOUR });
    await beatStatus(dir, { lanesOf: quietLane(), now: () => t0 + HOUR + 5 * 60_000 });
    await beatStatus(dir, { lanesOf: workingLane(), now: () => t0 + 2 * HOUR });

    expect(calls).toHaveLength(4);
    expect(flagOf(calls[0], '--edit')).toBeUndefined();
    expect(flagOf(calls[1], '--edit')).toBe('101');
    expect(flagOf(calls[2], '--edit')).toBe('101');
    expect(flagOf(calls[3], '--edit')).toBe('101');
    expect(newestStatus([{ kind: 'message', type: 'status', context: 'HU-10', author: 'jorge', conclusion: flagOf(calls[2], '--text'), updatedAt: '2026-11-12T11:05:00Z' }], 'HU-10', 'jorge')).toEqual({ state: 'stopped', at: '2026-11-12T11:05:00Z' });
    expect(newestStatus([{ kind: 'message', type: 'status', context: 'HU-10', author: 'jorge', conclusion: flagOf(calls[3], '--text'), updatedAt: '2026-11-12T12:00:00Z' }], 'HU-10', 'jorge')).toEqual({ state: 'working', at: '2026-11-12T12:00:00Z' });
  });

  it('keeps the comment id across a stopped status past 24 hours even when another card rewrites the record (HU-6148)', async () => {
    const calls = [];
    let nextId = 101;
    execHandler = async (_file, argv) => {
      calls.push(argv);
      const edit = flagOf(argv, '--edit');
      return { stdout: edit ? `edited message ${edit}\n` : `posted message ${nextId++}\n`, stderr: '' };
    };
    const t0 = Date.parse('2026-11-12T10:00:00Z');
    await beatStatus(dir, { lanesOf: workingLane('HU-10'), now: () => t0 });
    await beatStatus(dir, { lanesOf: quietLane('HU-10'), now: () => t0 + 60_000 });
    await beatStatus(dir, { lanesOf: () => twoLanes().filter((l) => l.lane === 'b'), now: () => t0 + 25 * HOUR });
    await beatStatus(dir, { lanesOf: twoLanes, now: () => t0 + 26 * HOUR });

    const hu10Calls = calls.filter((c) => flagOf(c, '--context') === 'HU-10');
    expect(hu10Calls).toHaveLength(3);
    expect(flagOf(hu10Calls[0], '--edit')).toBeUndefined();
    expect(flagOf(hu10Calls[1], '--edit')).toBe('101');
    expect(flagOf(hu10Calls[2], '--edit')).toBe('101');
  });

  it('posts and saves the id when an older record entry has no comment id (HU-6148)', async () => {
    const t0 = Date.parse('2026-11-12T10:00:00Z');
    mkdirSync(join(dir, '.karajan'), { recursive: true });
    writeFileSync(join(dir, '.karajan', 'link-status.json'), JSON.stringify({ 'HU-10': { state: 'working', at: t0 } }));
    const calls = [];
    execHandler = async (_file, argv) => {
      calls.push(argv);
      const edit = flagOf(argv, '--edit');
      return { stdout: edit ? `edited message ${edit}\n` : 'posted message 303\n', stderr: '' };
    };
    await beatStatus(dir, { lanesOf: workingLane(), now: () => t0 + HOUR });
    await beatStatus(dir, { lanesOf: workingLane(), now: () => t0 + 2 * HOUR });

    expect(calls).toHaveLength(2);
    expect(flagOf(calls[0], '--edit')).toBeUndefined();
    expect(flagOf(calls[1], '--edit')).toBe('303');
  });

  it('gives two different texts for two hours in a row, and newestStatus reads both as working (HU-6148)', async () => {
    const calls = [];
    execHandler = async (_file, argv) => {
      calls.push(argv);
      const edit = flagOf(argv, '--edit');
      return { stdout: edit ? `edited message ${edit}\n` : 'posted message 101\n', stderr: '' };
    };
    const t1 = Date.parse('2026-11-12T10:00:00Z');
    const t2 = Date.parse('2026-11-12T11:00:00Z');
    await beatStatus(dir, { lanesOf: workingLane(), now: () => t1 });
    await beatStatus(dir, { lanesOf: workingLane(), now: () => t2 });

    const text1 = flagOf(calls[0], '--text');
    const text2 = flagOf(calls[1], '--text');
    expect(text1).not.toBe(text2);
    expect(newestStatus([{ kind: 'message', type: 'status', context: 'HU-10', author: 'jorge', conclusion: text1, updatedAt: '2026-11-12T10:00:00Z' }], 'HU-10', 'jorge')).toEqual({ state: 'working', at: '2026-11-12T10:00:00Z' });
    expect(newestStatus([{ kind: 'message', type: 'status', context: 'HU-10', author: 'jorge', conclusion: text2, updatedAt: '2026-11-12T11:00:00Z' }], 'HU-10', 'jorge')).toEqual({ state: 'working', at: '2026-11-12T11:00:00Z' });
  });

  it('keeps the new id after a deleted comment falls back to posting one new comment (HU-6148)', async () => {
    const calls = [];
    execHandler = async (_file, argv) => {
      calls.push(argv);
      const edit = flagOf(argv, '--edit');
      if (!edit) return { stdout: 'posted message 101\n', stderr: '' };
      if (edit === '101') return { stdout: 'posted message 202\n', stderr: '' };
      return { stdout: `edited message ${edit}\n`, stderr: '' };
    };
    const t0 = Date.parse('2026-11-12T10:00:00Z');
    await beatStatus(dir, { lanesOf: workingLane(), now: () => t0 });
    await beatStatus(dir, { lanesOf: workingLane(), now: () => t0 + HOUR });
    await beatStatus(dir, { lanesOf: workingLane(), now: () => t0 + 2 * HOUR });

    expect(calls).toHaveLength(3);
    expect(flagOf(calls[0], '--edit')).toBeUndefined();
    expect(flagOf(calls[1], '--edit')).toBe('101');
    expect(flagOf(calls[2], '--edit')).toBe('202');
  });

  it('logs a failed or refused edit, records nothing, posts no new comment, and retries on the next beat (HU-6148)', async () => {
    const calls = [];
    let shouldFail = false;
    execHandler = async (_file, argv) => {
      calls.push(argv);
      if (shouldFail) throw new Error('refused (privacy_block): blocked');
      const edit = flagOf(argv, '--edit');
      return { stdout: edit ? `edited message ${edit}\n` : 'posted message 101\n', stderr: '' };
    };
    const warned = [];
    const log = { warn: (m) => warned.push(m) };
    const t0 = Date.parse('2026-11-12T10:00:00Z');
    await beatStatus(dir, { lanesOf: workingLane(), now: () => t0, log });
    const before = JSON.parse(readFileSync(join(dir, '.karajan', 'link-status.json'), 'utf8'));

    shouldFail = true;
    await beatStatus(dir, { lanesOf: workingLane(), now: () => t0 + HOUR, log });
    const afterFail = JSON.parse(readFileSync(join(dir, '.karajan', 'link-status.json'), 'utf8'));

    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain('HU-10');
    expect(afterFail).toEqual(before);

    shouldFail = false;
    await beatStatus(dir, { lanesOf: workingLane(), now: () => t0 + HOUR + 5 * 60_000, log });
    const afterRetry = JSON.parse(readFileSync(join(dir, '.karajan', 'link-status.json'), 'utf8'));

    expect(calls).toHaveLength(3);
    expect(flagOf(calls[1], '--edit')).toBe('101');
    expect(flagOf(calls[2], '--edit')).toBe('101');
    expect(afterRetry['HU-10'].at).toBe(t0 + HOUR + 5 * 60_000);
  });
});
