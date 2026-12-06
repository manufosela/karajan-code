// KJC-TSK-1590 (asked by the maintainer on 2026-11-13): a side panel lists the projects and opens
// only the chosen factory, instead of every factory at once.
import { describe, expect, it } from 'vitest';

import { liveEntries, opensInPlace, panelBadge, panelEntries, panelHref, panelLine, projectOf } from '../public/stage/project-panel.js';

const lane = (name, working = 0, cards = []) => ({ lane: name, working: Array.from({ length: working }, () => ({ agent: 'claude' })), cards });
const card = (id, status) => ({ id, status, lane: 'main', at: '2026-11-13T08:00:00.000Z' });

describe('panelEntries', () => {
  const factories = [
    { project: 'home_a', name: 'karajan-code', lanes: [lane('main', 1, [card('HU-1', 'running')]), lane('HU-2-x', 2, [card('HU-2', 'running'), card('HU-3', 'done')])] },
    { project: 'home_b', name: 'grebla', lanes: [lane('main')] },
  ];

  // KJC-TSK-1629 (the maintainer, 2026-11-14): "the list should be sorted alphabetically, to find them".
  it('one entry per factory, alphabetically by name, with its agents at work and its cards in progress', () => {
    expect(panelEntries(factories, 'home_b')).toEqual([
      { project: 'home_b', name: 'grebla', working: 0, resting: 0, done: 0, doing: 0, waiting: 0, accounts: [], current: true },
      { project: 'home_a', name: 'karajan-code', working: 3, resting: 0, done: 0, doing: 2, waiting: 0, accounts: [], current: false },
    ]);
  });

  it('the alphabet ignores case and accents', () => {
    const names = ['Zeta', 'ávila', 'beta', 'Alfa'].map((name) => ({ project: name, name, lanes: [] }));
    expect(panelEntries(names, null).map((e) => e.name)).toEqual(['Alfa', 'ávila', 'beta', 'Zeta']);
  });

  // KJC-TSK-1605 (the maintainer, 2026-11-13): the panel flags the factories that need a human.
  it('counts the handoffs that wait for the human in every lane of a factory', () => {
    const mailed = [{ project: 'p', name: 'p', lanes: [{ ...lane('main'), mail: 2 }, { ...lane('x'), mail: 1 }, lane('y')] }];
    expect(panelEntries(mailed, null)[0].waiting).toBe(3);
  });

  it('a card that went through two lanes counts once', () => {
    const twice = [{ project: 'p', name: 'p', lanes: [lane('main', 0, [card('HU-1', 'running')]), lane('x', 0, [card('HU-1', 'running')])] }];
    expect(panelEntries(twice, null)[0].doing).toBe(1);
  });
});

// KJC-TSK-1690 (the maintainer, 2026-11-18): "only the ones with a connection, not the ones that are
// not open; I see many that are stopped".
describe('liveEntries', () => {
  const entry = (project, working, current = false) => ({ project, name: project, working, doing: 0, waiting: 0, current });

  it('keeps the factories with an agent in them, working or waiting, and the one on screen', () => {
    const entries = [entry('a', 2), entry('b', 0), entry('c', 0, true), entry('d', 1)];
    expect(liveEntries(entries).map((e) => e.project)).toEqual(['a', 'c', 'd']);
  });

  it('is empty when no factory has a session on and none is open', () => {
    expect(liveEntries([entry('a', 0), entry('b', 0)])).toEqual([]);
  });

  // KJC-BUG-0705: there is no map of every factory any more, so no option keeps the stopped ones.
  it('takes no options: the stopped factories never come back', () => {
    expect(liveEntries.length).toBe(1);
    expect(liveEntries([entry('a', 2), entry('b', 0)], { map: true }).map((e) => e.project)).toEqual(['a']);
  });

  // Codex, PR #5507: with the map gone, a stopped project whose handoffs wait for the person must stay
  // in the list (and in the tab's count), or its notices are lost.
  it('keeps a stopped project that has notices waiting for the person', () => {
    const entries = [entry('a', 0), { ...entry('b', 0), waiting: 2 }];
    expect(liveEntries(entries).map((e) => e.project)).toEqual(['b']);
  });
});

describe('panelLine', () => {
  it('says what goes on in it, or that it is quiet', () => {
    expect(panelLine({ working: 3, doing: 2 })).toBe('3 at work · 2 in progress');
    expect(panelLine({ working: 1, doing: 0 })).toBe('1 at work');
    expect(panelLine({ working: 0, doing: 1 })).toBe('1 in progress');
    expect(panelLine({ working: 0, doing: 0 })).toBe('quiet');
  });
});

describe('panelBadge', () => {
  it('says how many things wait for the human, for the eye and for a screen reader; none when nothing does', () => {
    expect(panelBadge({ waiting: 3 })).toEqual({ text: '3', label: '3 waiting for you' });
    expect(panelBadge({ waiting: 1 })).toEqual({ text: '1', label: '1 waiting for you' });
    expect(panelBadge({ waiting: 0 })).toBeNull();
  });
});

describe('panelHref', () => {
  it('opens the factory of that project alone', () => {
    expect(panelHref('home_manu_ws npm/x')).toBe('/stage.html?project=home_manu_ws%20npm%2Fx');
  });
});

// KJC-TSK-1613 (the maintainer, 2026-11-14): "and switching project reloads everything? really?"
describe('opensInPlace', () => {
  const click = (extra = {}) => ({ button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...extra });

  it('a plain click switches the factory in the same page', () => {
    expect(opensInPlace(click())).toBe(true);
  });

  it('a click that asks for another tab or window is left to the browser', () => {
    for (const key of ['metaKey', 'ctrlKey', 'shiftKey', 'altKey']) expect(opensInPlace(click({ [key]: true }))).toBe(false);
    expect(opensInPlace(click({ button: 1 }))).toBe(false);
  });
});

describe('projectOf', () => {
  it('the project a stage address opens, the one panelHref writes', () => {
    expect(projectOf(new URL(panelHref('home_manu_ws npm/x'), 'http://board').search)).toBe('home_manu_ws npm/x');
    expect(projectOf('?map=1')).toBeNull();
  });
});
