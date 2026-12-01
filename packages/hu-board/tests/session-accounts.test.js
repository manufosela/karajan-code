// KJC-TSK-1862 (the maintainer, 2026-12-01): the projects panel says whether a project's sessions run
// on claude, claude-tribbu or claude-tribbu2. The homes may share their transcripts, so only the
// sessions folder of each tells the account.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { registeredAccounts, sessionAccounts } from '../src/session-accounts.js';
import { stageSummary } from '../src/stage-map.js';

let home;
const session = (claudeDir, file, record) => {
  const dir = join(home, claudeDir, 'sessions');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, file), typeof record === 'string' ? record : JSON.stringify(record));
};

beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'hu-board-session-accounts-')); });
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe('sessionAccounts', () => {
  it('names the Claude home each session is in, without its dot', () => {
    session('.claude', '1.json', { sessionId: 'a', updatedAt: 1 });
    session('.claude-tribbu', '2.json', { sessionId: 'b', updatedAt: 1 });
    session('.claude-tribbu2', '3.json', { sessionId: 'c', updatedAt: 1 });
    expect(Object.fromEntries(sessionAccounts({ home, accounts: [] }))).toEqual({ a: 'claude', b: 'claude-tribbu', c: 'claude-tribbu2' });
  });

  it('a session resumed on another account is on the one that wrote it last', () => {
    session('.claude', '1.json', { sessionId: 'a', updatedAt: 20 });
    session('.claude-tribbu', '2.json', { sessionId: 'a', updatedAt: 30 });
    session('.claude-tribbu2', '3.json', { sessionId: 'a', updatedAt: 10 });
    expect(sessionAccounts({ home, accounts: [] }).get('a')).toBe('claude-tribbu');
  });

  it('skips what is not a session record, and never reads a key', () => {
    session('.claude', '1.json', '{ cut');
    session('.claude', '2.json', { updatedAt: 1 });
    session('.claude', '3.json', { sessionId: 'a' });
    session('.claude', '4.abc.key', { sessionId: 'k', updatedAt: 1 });
    session('.claude', '5.json', 'null');
    expect([...sessionAccounts({ home, accounts: [] })]).toEqual([]);
  });

  it('reads only the folders that are a Claude home', () => {
    session('.claudette', '1.json', { sessionId: 'a', updatedAt: 1 });
    session('claude-tribbu', '2.json', { sessionId: 'b', updatedAt: 1 });
    mkdirSync(join(home, '.claude-empty'));
    writeFileSync(join(home, '.claude.json'), '{}');
    expect([...sessionAccounts({ home, accounts: [] })]).toEqual([]);
  });

  it('says nothing of a home whose sessions are a link to the folder of another', () => {
    session('.claude', '1.json', { sessionId: 'a', updatedAt: 1 });
    mkdirSync(join(home, '.claude-aaa'));
    symlinkSync(join(home, '.claude', 'sessions'), join(home, '.claude-aaa', 'sessions'));
    mkdirSync(join(home, '.claude-zzz'));
    symlinkSync(join(home, '.claude', 'sessions'), join(home, '.claude-zzz', 'sessions'));
    expect(sessionAccounts({ home, accounts: [] }).get('a')).toBe('claude');
  });

  it('is empty when there is no such home', () => {
    expect([...sessionAccounts({ home: join(home, 'none'), accounts: [] })]).toEqual([]);
  });

  it('reads the accounts of kj account too, by their id when their folder is not a Claude home', () => {
    session('.claude', '1.json', { sessionId: 'a', updatedAt: 1 });
    session('logins/work', '2.json', { sessionId: 'b', updatedAt: 1 });
    const accounts = [{ id: 'personal', dir: join(home, '.claude') }, { id: 'work', dir: join(home, 'logins/work') }];
    expect(Object.fromEntries(sessionAccounts({ home, accounts }))).toEqual({ a: 'claude', b: 'work' });
  });
});

describe('registeredAccounts', () => {
  const store = (data) => {
    const file = join(home, 'accounts.json');
    writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
    return file;
  };

  it('is the Claude accounts of accounts.json, their id and folder alone', () => {
    const file = store({ accounts: [{ id: 'work', provider: 'claude', dir: '/l/work', pace: {} }, { id: 'cx', provider: 'codex', dir: '/l/cx' }] });
    expect(registeredAccounts(file)).toEqual([{ id: 'work', dir: '/l/work' }]);
  });

  it('is empty when there is no store, or it cannot be read', () => {
    expect(registeredAccounts(join(home, 'none.json'))).toEqual([]);
    expect(registeredAccounts(store('{ cut'))).toEqual([]);
    expect(registeredAccounts(store({ accounts: [null, { id: 'x', provider: 'claude' }] }))).toEqual([]);
  });
});

describe('the summary of the projects panel', () => {
  it('says the account of each session it knows, and nothing of the rest', () => {
    const working = [{ role: 'host', id: 's1' }, { role: 'host', id: 's2', waiting: 'rest' }, { role: 'coder' }];
    const deps = { projects: [{ id: 'a' }], dirOf: () => '/w/a', lanesOf: () => [{ lane: 'main', working }], accounts: new Map([['s2', 'claude-tribbu']]) };
    expect(stageSummary(deps)[0].lanes[0].working).toEqual([{ role: 'host' }, { role: 'host', waiting: 'rest', account: 'claude-tribbu' }, { role: 'coder' }]);
  });
});
