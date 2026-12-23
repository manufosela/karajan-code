// KJC-TSK-1570, KJC-TSK-2022: the panel saves one optional colour for the person.
import { describe, expect, it } from 'vitest';

import { avatarFromForm, formOf } from '../public/stage/avatars.js';

// KJC-TSK-1603 (the maintainer, 2026-11-13): one colour of the person's own, for all their robots;
// no colour per role.
describe('avatarFromForm', () => {
  it('keeps the person\'s colour only when ticked as their own', () => {
    expect(avatarFromForm([['emblem', 'owl'], ['own-color', 'on'], ['color', '#FFCC00']])).toEqual({ color: '#ffcc00' });
    expect(avatarFromForm([['emblem', 'owl'], ['color', '#FFCC00']])).toEqual({ color: null });
  });

  it('drops an old emblem and rejects an invalid colour', () => {
    expect(avatarFromForm([['emblem', 'dragon'], ['own-color', 'on'], ['color', 'red']])).toEqual({ color: null });
    expect(avatarFromForm([])).toEqual({ color: null });
  });
});

describe('formOf', () => {
  it('fills the form from a saved colour, ticked', () => {
    expect(formOf({ color: '#ffcc00' })).toEqual({ own: true, color: '#ffcc00' });
  });

  it('a saved colour per role comes as the person\'s colour', () => {
    expect(formOf({ emblem: 'fox', colors: { host: '#ffcc00' } }).color).toBe('#ffcc00');
  });

  it('starts empty without an avatar', () => {
    expect(formOf(null)).toEqual({ own: false, color: '#c0c8d0' });
  });
});

it('shows only the colour controls and labels them Your colour', async () => {
  const { readFileSync } = await import('node:fs');
  const html = readFileSync(new URL('../public/stage.html', import.meta.url), 'utf8');
  const panel = readFileSync(new URL('../public/stage/avatar-panel.js', import.meta.url), 'utf8');
  expect(html).toMatch(/id="stage-avatar"[^>]*>[^<]*(?:<span[^>]*>[^<]*<\/span>)?\s*Your colour\s*<\/button>/i);
  expect(html).not.toMatch(/\.avatar-emblems\b|\.avatar-name\b/);
  expect(panel).toMatch(/textContent:\s*['"]Your colour['"]/);
  expect(panel).toMatch(/type:\s*['"]checkbox['"]/);
  expect(panel).toMatch(/type:\s*['"]color['"]/);
  expect(panel).not.toMatch(/EMBLEMS|emblemField|name:\s*['"]emblem['"]/);
});
