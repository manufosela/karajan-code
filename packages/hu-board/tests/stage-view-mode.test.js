// KJC-TSK-1892 (the maintainer, 2026-12-06): "show the side list in the centre, so no animation
// runs (it takes a lot of CPU) and I can stay on the page watching for notices".
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { VIEW_ITEM, factoryHref, rememberView, viewHref, viewOf, viewSwitch } from '../public/stage/view-mode.js';

const memory = (item = null) => {
  const items = new Map(item === null ? [] : [[VIEW_ITEM, item]]);
  return { getItem: (k) => items.get(k) ?? null, setItem: (k, v) => items.set(k, String(v)), removeItem: (k) => items.delete(k), items };
};
const blocked = () => { throw new Error('storage blocked'); };

describe('viewOf', () => {
  it('is the factory by default', () => {
    expect(viewOf('', () => memory())).toBe('factory');
    expect(viewOf('?project=karajan', () => memory())).toBe('factory');
  });

  it('is the list when this browser remembers it', () => {
    expect(viewOf('', () => memory('list'))).toBe('list');
    expect(viewOf('?project=karajan', () => memory('list'))).toBe('list');
  });

  it('takes the view in the address over the remembered one', () => {
    expect(viewOf('?view=list', () => memory())).toBe('list');
    expect(viewOf('?view=factory', () => memory('list'))).toBe('factory');
  });

  it('ignores an unknown view, in the address or remembered', () => {
    expect(viewOf('?view=wall', () => memory())).toBe('factory');
    expect(viewOf('?view=wall', () => memory('list'))).toBe('list');
    expect(viewOf('', () => memory('wall'))).toBe('factory');
  });

  it('opens the map of every factory in 3D even when the list is remembered (codex on HU-5483)', () => {
    expect(viewOf('?map=1', () => memory('list'))).toBe('factory');
    expect(viewOf('?map=1&view=list', () => memory())).toBe('list');
  });

  it('is the factory when the storage cannot be read', () => {
    expect(viewOf('', blocked)).toBe('factory');
    expect(viewOf('?view=list', blocked)).toBe('list');
  });
});

describe('rememberView', () => {
  it('remembers the list, and forgets it for the factory', () => {
    const store = memory();
    rememberView(() => store, 'list');
    expect(store.items.get(VIEW_ITEM)).toBe('list');
    expect(viewOf('', () => store)).toBe('list');
    rememberView(() => store, 'factory');
    expect(store.items.has(VIEW_ITEM)).toBe(false);
  });

  it('does not throw when the storage cannot be written', () => {
    expect(() => rememberView(blocked, 'list')).not.toThrow();
  });
});

describe('viewSwitch', () => {
  it('offers the other view, named for the button', () => {
    expect(viewSwitch('factory')).toEqual({ next: 'list', label: 'List' });
    expect(viewSwitch('list')).toEqual({ next: 'factory', label: 'Factory' });
  });
});

describe('viewHref', () => {
  it('puts the view in the address and keeps the rest of it', () => {
    expect(viewHref('', 'list')).toBe('?view=list');
    expect(viewHref('?project=karajan', 'list')).toBe('?project=karajan&view=list');
    expect(viewHref('?view=list&project=karajan', 'factory')).toBe('?view=factory&project=karajan');
    expect(viewHref('?map=1&token=abc', 'list')).toBe('?map=1&token=abc&view=list');
  });
});

describe('factoryHref', () => {
  it('a project link always opens its factory in the factory view, from the list or the map (codex on #5486)', () => {
    expect(factoryHref('/stage.html?project=karajan', '')).toBe('/stage.html?project=karajan&view=factory');
    expect(factoryHref('/stage.html?project=karajan', '?view=list&project=ox')).toBe('/stage.html?project=karajan&view=factory');
  });

  it('keeps the token of the address, so the page it opens is still let in (codex on #5486)', () => {
    expect(factoryHref('/stage.html?project=karajan', '?view=list&token=s3cr%26t')).toBe('/stage.html?project=karajan&view=factory&token=s3cr%26t');
    expect(factoryHref('/stage.html?project=karajan', '?map=1&token=abc')).toBe('/stage.html?project=karajan&view=factory&token=abc');
  });
});

describe('the stage page', () => {
  const html = readFileSync(new URL('../public/stage.html', import.meta.url), 'utf8');
  const main = readFileSync(new URL('../public/stage/main.js', import.meta.url), 'utf8');

  it('has the view button in the header', () => {
    const header = html.slice(html.indexOf('<header>'), html.indexOf('</header>'));
    expect(header).toMatch(/<button type="button" id="stage-view"/);
  });

  it('centres the projects panel in the list view, on a wide and a narrow screen (codex on HU-5483)', () => {
    const rule = (selector) => html.match(new RegExp(`${selector.replaceAll(/[[\]"=]/g, (c) => `\\${c}`)} \\{([^}]*)\\}`))?.[1] ?? '';
    const panel = rule('body[data-view="list"] #stage-projects');
    expect(panel).toMatch(/display: block/);
    expect(panel).toMatch(/left: 50%/);
    expect(panel).toMatch(/transform: translateX\(-50%\)/);
    expect(panel).toMatch(/width: min\(720px, calc\(100vw - 32px\)\)/);
    expect(rule('body[data-view="list"] #stage-projects-toggle')).toMatch(/display: none/);
    // after the narrow-screen rules, so it wins there too
    expect(html.indexOf('body[data-view="list"] #stage-projects {')).toBeGreaterThan(html.indexOf('#stage-projects.stage-projects-open { display: block; }'));
  });

  it('starts the 3D stage only in the factory view', () => {
    expect(main).toMatch(/from '\.\/view-mode\.js'/);
    expect(main).toMatch(/if \(view === 'list'\) \{\s*showListOnly\(\);\s*await mountProjectPanel\(\);\s*\} else await Promise\.all\(\[mountProjectPanel\(\), startStage\(\)\]\);/);
    expect(main.match(/(?<!function )startStage\(\)/g)).toHaveLength(1);
  });

  it('never switches the factory in place from the list view', () => {
    expect(main).toMatch(/if \(wantsMap \|\| view === 'list' \|\| !opensInPlace\(event\)\) return;/);
    expect(main).toMatch(/factoryHref\(panelHref\(entry\.project\), location\.search\)/);
  });
});
