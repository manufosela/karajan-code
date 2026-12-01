// KJC-TSK-1862 (the maintainer, 2026-12-01): "can the side panel show whether the projects are of
// claude, claude-tribbu or claude-tribbu2, and filter by it?"
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { ACCOUNT_ITEM, byAccount, filterChoices, rememberAccount, rememberedAccount } from '../public/stage/account-filter.js';
import { panelEntries } from '../public/stage/project-panel.js';

const host = (account, extra = {}) => ({ role: 'host', ...(account ? { account } : {}), ...extra });
const factory = (name, ...lanes) => ({ project: name, name, lanes: lanes.map((working, i) => ({ lane: `l${i}`, working, cards: [] })) });
const entries = panelEntries([
  factory('ox', []),
  factory('karajan', [host('claude')], [host('claude'), { role: 'coder' }]),
  factory('portal', [host('claude-tribbu2')], [host('claude-tribbu')]),
], null);

describe('panelEntries', () => {
  it('each project carries the accounts of its sessions, once each, in order; none without a session', () => {
    expect(entries.map((e) => [e.name, e.accounts])).toEqual([['karajan', ['claude']], ['ox', []], ['portal', ['claude-tribbu', 'claude-tribbu2']]]);
  });
});

describe('filterChoices', () => {
  it('offers All and each account with a session, the chosen one pressed', () => {
    expect(filterChoices(entries, 'claude-tribbu')).toEqual([
      { account: null, label: 'All', pressed: false },
      { account: 'claude', label: 'claude', pressed: false },
      { account: 'claude-tribbu', label: 'claude-tribbu', pressed: true },
      { account: 'claude-tribbu2', label: 'claude-tribbu2', pressed: false },
    ]);
    expect(filterChoices(entries, null)[0]).toEqual({ account: null, label: 'All', pressed: true });
  });

  it('offers nothing when there is only one account and nothing to undo', () => {
    expect(filterChoices(entries.slice(0, 1), null)).toEqual([]);
    expect(filterChoices([], null)).toEqual([]);
  });

  it('keeps the chosen account to undo it, even with no session on', () => {
    expect(filterChoices(entries.slice(0, 1), 'claude-ox').map((c) => [c.label, c.pressed])).toEqual([['All', false], ['claude', false], ['claude-ox', true]]);
    expect(filterChoices(entries.slice(0, 1), 'claude').map((c) => c.label)).toEqual(['All', 'claude']);
  });
});

describe('byAccount', () => {
  it('keeps the projects of the account; all of them when none is chosen', () => {
    expect(byAccount(entries, 'claude-tribbu2').map((e) => e.name)).toEqual(['portal']);
    expect(byAccount(entries, 'claude').map((e) => e.name)).toEqual(['karajan']);
    expect(byAccount(entries, 'claude-ox')).toEqual([]);
    expect(byAccount(entries, null)).toEqual(entries);
  });
});

describe('the choice', () => {
  it('stays in this browser, and All forgets it', () => {
    const items = new Map();
    const storage = () => ({ getItem: (k) => items.get(k) ?? null, setItem: (k, v) => items.set(k, v), removeItem: (k) => items.delete(k) });
    expect(rememberedAccount(storage)).toBeNull();
    rememberAccount(storage, 'claude-tribbu');
    expect(items.get(ACCOUNT_ITEM)).toBe('claude-tribbu');
    expect(rememberedAccount(storage)).toBe('claude-tribbu');
    rememberAccount(storage, null);
    expect(items.has(ACCOUNT_ITEM)).toBe(false);
  });

  it('lasts the visit when the browser refuses its storage', () => {
    const storage = () => { throw new Error('blocked'); };
    expect(rememberedAccount(storage)).toBeNull();
    expect(() => rememberAccount(storage, 'claude')).not.toThrow();
  });
});

describe('the stage page', () => {
  it('has the filter over the list, a native group named for a screen reader', () => {
    const page = readFileSync(new URL('../public/stage.html', import.meta.url), 'utf8');
    expect(page).toMatch(/<\/dl><fieldset id="stage-accounts" aria-label="Filter by Claude account" hidden><\/fieldset><p>/);
  });
});
