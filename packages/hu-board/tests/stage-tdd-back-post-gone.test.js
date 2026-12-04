// KJC-TSK-1869 (the maintainer, 2026-12-04): each workshop has its own TDD traffic light (KJC-TSK-1868), so the
// single one at the back goes. TDD stays one of the method's seven pieces (atril's skills, the legend), but it
// has no post in the row: no piece to build, light, flash or move there.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

import { ROW_POSTS, STATIONS, POSTS } from '../public/stage/layout.js';
import { METHOD_PIECES, cueFor } from '../public/stage/director.js';
import { CARDS } from '../public/stage/legend.js';
import { cardsIn } from '../public/stage/legend-es.js';

const crew = readFileSync(new URL('../public/stage/crew.js', import.meta.url), 'utf8');
const live = readFileSync(new URL('../public/stage/live.js', import.meta.url), 'utf8');

describe('the back row has no TDD post', () => {
  it('keeps TDD among the seven pieces but gives it no post', () => {
    expect(STATIONS).toContain('tdd');
    expect(ROW_POSTS).not.toContain('tdd');
    expect(POSTS).not.toContain('tdd');
  });

  it('builds a piece only for the posts of the row', () => {
    expect(crew).toMatch(/STATIONS\.filter\(\(id\) => ROW_POSTS\.includes\(id\)/); // KJC-TSK-1873: and the lookout's
  });

  it('flashes no TDD piece on a check: the workshop lights do it', () => {
    expect(METHOD_PIECES.has('tdd')).toBe(false);
    for (const outcome of ['pass', 'refuse']) expect(cueFor({ type: 'method-check', piece: 'tdd', outcome })).toBeNull();
    expect(cueFor({ type: 'method-check', piece: 'steward', outcome: 'pass' })).toMatchObject({ piece: 'steward' }); // KJC-TSK-1875
  });

  it('moves only the pieces it has', () => {
    expect(live).toMatch(/Object\.keys\(DRONE_TINT\)\.filter\(\(id\) => pieces\[id\]\)/);
  });
});

describe('the legend tells the light of each workshop', () => {
  const text = (cards) => {
    const card = cards.find((c) => c.id === 'tdd');
    return [card.when, ...card.marks.map((m) => `${m.mark} ${m.means}`)].join(' ').toLowerCase();
  };

  it('in English and Spanish, and no post', () => {
    expect(text(CARDS)).toMatch(/each workshop/);
    expect(text(CARDS)).not.toMatch(/\bpost\b/);
    expect(text(cardsIn('es'))).toMatch(/cada bloque/);
    expect(text(cardsIn('es'))).not.toMatch(/poste|puesto/);
  });
});
