// KJC-TSK-1892, step 2 (the maintainer, 2026-12-06): in the list view the notices show at once,
// and the tab tells how many there are, to see them from another tab.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { noticeTitle, panelEvery } from '../public/stage/view-mode.js';

describe('panelEvery', () => {
  it('asks for the summary every 5 s in the list view and every 30 s in the factory', () => {
    expect(panelEvery('list')).toBe(5_000);
    expect(panelEvery('factory')).toBe(30_000);
  });
});

describe('noticeTitle', () => {
  const base = 'kj stage · Karajan HU Board';

  it('puts the notices waiting for the person, summed over the projects, before the title', () => {
    expect(noticeTitle(base, [{ waiting: 2 }, { waiting: 0 }, { waiting: 1 }])).toBe(`(3) ${base}`);
  });

  it('leaves the title alone with no notice', () => {
    expect(noticeTitle(base, [{ waiting: 0 }, {}])).toBe(base);
    expect(noticeTitle(base, [])).toBe(base);
  });
});

describe('the stage page', () => {
  const main = readFileSync(new URL('../public/stage/main.js', import.meta.url), 'utf8');

  it('asks for the summary at the pace of its view', () => {
    expect(main).toMatch(/\}, panelEvery\(view\)\);/);
    expect(main).not.toMatch(/PANEL_MS/);
  });

  it('titles the tab with the notices of the projects it lists', () => {
    expect(main).toMatch(/const pageTitle = document\.title;/);
    expect(main).toMatch(/document\.title = noticeTitle\(pageTitle, shown\);/);
  });
});
