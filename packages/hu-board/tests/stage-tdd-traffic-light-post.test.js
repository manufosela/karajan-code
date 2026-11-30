// KJC-TSK-1854 (the maintainer, 2026-11-29): "sigo sin ver TDD que no sea karajan y que no pase por
// encima de otros muñecos". TDD is a traffic light standing on its own post: no Karajan robot, and it
// never walks to a workshop; only its lamps change. three.js only loads in the browser (import map), so
// the mesh is checked on the sizes it is built from and on which builder crew.js calls.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

import { TRAFFIC_LIGHT_POST } from '../public/stage/traffic-light.js';
import { costumeOfPiece } from '../public/stage/piece-costumes.js';
import { withVisit } from '../public/stage/piece-visit.js';
import { CARDS } from '../public/stage/legend.js';
import { cardsIn } from '../public/stage/legend-es.js';

const crew = readFileSync(new URL('../public/stage/crew.js', import.meta.url), 'utf8');
const live = readFileSync(new URL('../public/stage/live.js', import.meta.url), 'utf8');

describe('the TDD traffic light on its post', () => {
  it('is no Karajan in costume: crew.js builds a traffic light post for it', () => {
    expect(costumeOfPiece('tdd')).toBeNull();
    expect(crew).toMatch(/id === 'tdd'\) return createTrafficLightPost\(\)/);
  });

  it('stands on a pole, about a figure tall, the three bulbs inside the housing, red on top', () => {
    const { pole, housing, lampRadius, lamps } = TRAFFIC_LIGHT_POST;
    const top = pole.height + housing.height;
    expect(top).toBeGreaterThan(1.2);
    expect(top).toBeLessThan(2);
    expect(lamps.red).toBeGreaterThan(lamps.amber);
    expect(lamps.amber).toBeGreaterThan(lamps.green);
    for (const y of Object.values(lamps)) expect(Math.abs(y) + lampRadius).toBeLessThan(housing.height / 2);
    expect(2 * lampRadius).toBeLessThan(housing.width);
  });

  it('never leaves its post: a TDD check sends no visit, and nothing walks a piece to a workshop', () => {
    for (const outcome of ['running', 'pass', 'refuse']) {
      expect(withVisit({}, { type: 'method-check', piece: 'tdd', outcome, lane: 'a' }, 0)).toEqual({});
    }
    expect(live).not.toMatch(/WALKS_TO_WORK/);
  });

  it('tells a traffic light on its post in the legend, with no inspector, in English and Spanish', () => {
    const text = (cards) => {
      const card = cards.find((c) => c.id === 'tdd');
      return [card.when, ...card.marks.map((m) => `${m.mark} ${m.means}`)].join(' ').toLowerCase();
    };
    const en = text(CARDS);
    const es = text(cardsIn('es'));
    for (const w of ['traffic light', 'red', 'amber', 'green']) expect(en).toContain(w);
    for (const w of ['semáforo', 'rojo', 'ámbar', 'verde']) expect(es).toContain(w);
    for (const w of ['inspector', 'karajan', 'desk']) expect(en).not.toContain(w);
    for (const w of ['inspector', 'karajan', 'mesa']) expect(es).not.toContain(w);
  });
});
