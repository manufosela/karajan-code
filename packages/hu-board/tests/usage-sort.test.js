import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const modulePath = new URL('../public/usage-sort.js', import.meta.url).href;
const loadSort = () => import(/* @vite-ignore */ modulePath);
const source = (name) => readFileSync(new URL(`../public/${name}`, import.meta.url), 'utf8');
const labels = ['Period', 'Project', 'Account', 'Calls', 'Tokens in', 'Tokens out', 'Cached', 'Cost (est.)', 'Time', 'Lines'];
const numericKeys = ['calls', 'tokensIn', 'tokensOut', 'cachedTokens', 'costUsd', 'durationMs'];

describe('HU-6001 usage table sorting', () => {
  it.each([
    ['2024', Date.UTC(2024, 0, 1)],
    ['2024-02', Date.UTC(2024, 1, 1)],
    ['2024-02-29', Date.UTC(2024, 1, 29)],
    ['2025-W01', Date.UTC(2024, 11, 30)],
  ])('periodStart returns the UTC start of %s', async (period, expected) => {
    const { periodStart } = await loadSort();
    expect(periodStart(period)).toBe(expected);
  });

  it.each(['total', ''])('periodStart rejects non-date period %s', async (period) => {
    const { periodStart } = await loadSort();
    expect(periodStart(period)).toBeNull();
  });

  it('declares the ten columns in display order', async () => {
    const { COLUMNS } = await loadSort();
    expect(COLUMNS.map((column) => column.label)).toEqual(labels);
    expect(new Set(COLUMNS.map((column) => column.key)).size).toBe(10);
  });

  it.each(numericKeys)('%s sorts numerically, with missing values last in both directions', async (key) => {
    const { sortRows } = await loadSort();
    const rows = [{ [key]: 10 }, { [key]: null }, { [key]: 9 }, { [key]: 0 }];
    expect(sortRows(rows, { key, dir: 'asc' }).map((row) => row[key])).toEqual([0, 9, 10, null]);
    expect(sortRows(rows, { key, dir: 'desc' }).map((row) => row[key])).toEqual([10, 9, 0, null]);
  });

  it('orders days, ISO weeks and months chronologically across year boundaries', async () => {
    const { sortRows } = await loadSort();
    const rows = ['2025-01-01', '2024-W52', '2024-12', '2025-W01', '2024-11-30'].map((period) => ({ period }));
    expect(sortRows(rows, { key: 'period', dir: 'asc' }).map((row) => row.period)).toEqual(['2024-11-30', '2024-12', '2024-W52', '2025-W01', '2025-01-01']);
    expect(sortRows(rows, { key: 'period', dir: 'desc' }).map((row) => row.period)).toEqual(['2025-01-01', '2025-W01', '2024-W52', '2024-12', '2024-11-30']);
  });

  it('sorts projects by displayed folder name with localeCompare', async () => {
    const { sortRows } = await loadSort();
    const rows = [{ project: '/z/Alpha' }, { project: 'C:\\a\\zeta' }, { project: '/m/éclair/' }];
    const expected = rows.toSorted((a, b) => a.project.split(/[\\/]/).filter(Boolean).at(-1).localeCompare(b.project.split(/[\\/]/).filter(Boolean).at(-1)));
    expect(sortRows(rows, { key: 'project', dir: 'asc' })).toEqual(expected);
  });

  it('sorts accounts by their displayed name including default login', async () => {
    const { sortRows } = await loadSort();
    const rows = [{ account: 'zebra' }, { account: null }, { account: 'alpha' }];
    const expected = rows.toSorted((a, b) => (a.account ?? 'default login').localeCompare(b.account ?? 'default login'));
    expect(sortRows(rows, { key: 'account', dir: 'asc' })).toEqual(expected);
  });

  it('sorts lines by the sum of added and removed, with only completely missing values last', async () => {
    const { sortRows } = await loadSort();
    const rows = [{ linesAdded: 9, linesRemoved: 2 }, { linesAdded: null, linesRemoved: null }, { linesAdded: 10, linesRemoved: null }, { linesAdded: null, linesRemoved: 2 }];
    expect(sortRows(rows, { key: 'lines', dir: 'asc' })).toEqual([rows[3], rows[2], rows[0], rows[1]]);
    expect(sortRows(rows, { key: 'lines', dir: 'desc' })).toEqual([rows[0], rows[2], rows[3], rows[1]]);
  });

  it('keeps ties stable and does not mutate the input', async () => {
    const { sortRows } = await loadSort();
    const rows = [{ calls: 9, project: 'MARKER_first' }, { calls: 10 }, { calls: 9, project: 'MARKER_second' }];
    const original = [...rows];
    const sorted = sortRows(rows, { key: 'calls', dir: 'asc' });
    expect(sorted).toEqual([rows[0], rows[2], rows[1]]);
    expect(sorted).not.toBe(rows);
    expect(rows).toEqual(original);
  });

  it('preserves server order when no sort is selected', async () => {
    const { sortRows } = await loadSort();
    const rows = [{ calls: 9 }, { calls: 2 }, { calls: 10 }];
    expect(sortRows(rows, null)).toEqual(rows);
    expect(sortRows(rows, null)).not.toBe(rows);
  });

  it('starts text and period ascending, numbers descending, and toggles only the same column', async () => {
    const { nextSort } = await loadSort();
    expect(nextSort(null, 'project')).toEqual({ key: 'project', dir: 'asc' });
    expect(nextSort(null, 'account')).toEqual({ key: 'account', dir: 'asc' });
    expect(nextSort(null, 'period')).toEqual({ key: 'period', dir: 'asc' });
    for (const key of [...numericKeys, 'lines']) expect(nextSort(null, key)).toEqual({ key, dir: 'desc' });
    expect(nextSort({ key: 'calls', dir: 'desc' }, 'calls')).toEqual({ key: 'calls', dir: 'asc' });
    expect(nextSort({ key: 'project', dir: 'asc' }, 'project')).toEqual({ key: 'project', dir: 'desc' });
    expect(nextSort({ key: 'calls', dir: 'asc' }, 'project')).toEqual({ key: 'project', dir: 'asc' });
  });

  it.each([['asc', 'ascending'], ['desc', 'descending']])('marks only the sorted header %s and offers keyboard-operable buttons', async (dir, aria) => {
    const { headerRow } = await loadSort();
    const headers = [...headerRow({ key: 'calls', dir }).matchAll(/<th\b([^>]*)>([\s\S]*?)<\/th>/gi)];
    expect(headers).toHaveLength(10);
    for (const [index, header] of headers.entries()) {
      expect(header[1]).toMatch(/\bscope=["']col["']/i);
      expect(header[1]).toMatch(new RegExp(`\\baria-sort=["']${index === 3 ? aria : 'none'}["']`, 'i'));
      expect(header[2]).toMatch(/<button\b[^>]*\btype=["']button["'][^>]*>/i);
      expect(header[2]).toContain(labels[index]);
    }
    expect(headers[3][2]).toMatch(/<[^>]+aria-hidden=["']true["'][^>]*>\s*[^\s<]+/i);
  });

  it('loads the usage page and its sorting module as ES modules', () => {
    expect(source('usage.html')).toMatch(/<script\b(?=[^>]*\btype=["']module["'])(?=[^>]*\bsrc=["'][^"']*usage\.js["'])[^>]*>/i);
    expect(source('usage.js')).toMatch(/import\s+[\s\S]*?from\s+["'][^"']*usage-sort\.js["']/);
  });
});
