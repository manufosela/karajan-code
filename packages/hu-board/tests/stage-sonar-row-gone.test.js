// KJC-TSK-1875 (the maintainer, 2026-12-04): Sonar is a light in each workshop (KJC-TSK-1872), so its figure
// leaves the back row, as TDD's did (KJC-TSK-1869). It stays one of the method's seven pieces (atril's skills, the
// legend), whose portrait is now its light.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

import { ROW_POSTS, STATIONS, POSTS } from '../public/stage/layout.js';
import { METHOD_PIECES, cueFor } from '../public/stage/director.js';
import { VISIT_SPOTS, withVisit } from '../public/stage/piece-visit.js';
import { costumeOfPiece } from '../public/stage/piece-costumes.js';
import { CARDS } from '../public/stage/legend.js';
import { cardsIn } from '../public/stage/legend-es.js';

const crew = readFileSync(new URL('../public/stage/crew.js', import.meta.url), 'utf8');

describe('the back row has no Sonar figure', () => {
  it('keeps Sonar among the seven pieces but gives it no post', () => {
    expect(STATIONS).toContain('sonar');
    expect(ROW_POSTS).not.toContain('sonar');
    expect(POSTS).not.toContain('sonar');
  });

  it('flashes, visits and dresses no Sonar figure', () => {
    expect(METHOD_PIECES.has('sonar')).toBe(false);
    for (const outcome of ['pass', 'refuse']) {
      expect(cueFor({ type: 'method-check', piece: 'sonar', outcome })).toBeNull();
      expect(withVisit({}, { type: 'method-check', piece: 'sonar', outcome, lane: 'a' }, 0)).toEqual({});
    }
    expect(VISIT_SPOTS).not.toHaveProperty('sonar');
    // KJC-BUG-0698: its costume stays for the landing film (tests/landing/film-stage-characters.test.js).
    expect(costumeOfPiece('sonar')).not.toBeNull();
  });

  it('draws its portrait as the light of a workshop, before any costume', () => {
    expect(crew).toMatch(/import \{ createSonarLight \} from '\.\/sonar-light\.js'/);
    expect(crew).toMatch(/id === 'sonar'\)/);
    expect(crew.indexOf("id === 'sonar')")).toBeLessThan(crew.indexOf('costumeOfPiece(id)'));
  });
});

describe('the legend tells the Sonar light of each workshop', () => {
  const text = (cards) => {
    const card = cards.find((c) => c.id === 'sonar');
    return [card.when, ...card.marks.map((m) => `${m.mark} ${m.means}`)].join(' ').toLowerCase();
  };

  it('in English and Spanish: blue while it analyses, then green or red, and no post nor costume', () => {
    const en = text(CARDS);
    const es = text(cardsIn('es'));
    for (const w of ['each workshop', 'blue', 'green', 'red']) expect(en).toContain(w);
    for (const w of ['cada bloque', 'azul', 'verde', 'roj']) expect(es).toContain(w);
    for (const w of ['post', 'headphones', 'karajan']) expect(en).not.toContain(w);
    for (const w of ['puesto', 'auriculares', 'karajan']) expect(es).not.toContain(w);
  });
});
