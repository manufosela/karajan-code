// KJC-TSK-1838 (the maintainer, 2026-11-28: "recuerda actualizar el cast con lo actual"): the cast
// shows the stage as it is now. The reviewer is an agent at its seat (KJC-TSK-1846); every agent kj
// launches comes and goes by the booth (KJC-TSK-1844); the crane stands by the warehouse; the wall
// drone rests on its pad (KJC-TSK-1845); the Sentinel shines its watch beam (KJC-TSK-1843); two rows,
// Karajan's behind the workshops (KJC-TSK-1842). Nothing it no longer does, in either language.
// KJC-TSK-1879 (the maintainer, 2026-12-05: «La grua cuando coge un bloque, sale volando, mejor entonces
// que sea un dron»): a drone, resting on its pad by the warehouse, carries the blocks; no crane any more.
import { describe, expect, it } from 'vitest';

import { CARDS } from '../public/stage/legend.js';
import { cardsIn } from '../public/stage/legend-es.js';

const card = (id, cards = CARDS) => cards.find((c) => c.id === id);
const text = (c) => [c.name, c.does, c.when, c.calledBy, ...(c.marks ?? []).flatMap((m) => [m.mark, m.means])].join(' ');

describe('the cast as the stage is now', () => {
  it('has the reviewer as an agent and the block drone among the things, and no crane', () => {
    expect(card('reviewer')).toMatchObject({ kind: 'agent' });
    expect(card('block-drone')).toMatchObject({ kind: 'thing', name: 'Block drone' });
    expect(card('crane')).toBeUndefined();
    for (const c of CARDS) expect(text(c)).not.toMatch(/crane|hook/i);
  });

  it('says the agents kj launches come and go by the booth, never out of Karajan', () => {
    for (const id of ['coder', 'reviewer', 'solomon']) expect(card(id).when).toMatch(/booth/i);
    for (const c of CARDS) expect(text(c)).not.toMatch(/buds out of Karajan|melts back into Karajan|No agent|front right/i);
  });

  it('shows the AI review piece going only to stamp a verdict, the wall drone on its pad and the Sentinel\'s beam', () => {
    expect(card('review').when).toMatch(/verdict/i);
    expect(card('review').when).not.toMatch(/while it reviews/i);
    expect(card('wall-drone').when).toMatch(/pad/i);
    expect(card('sentinel').when).toMatch(/beam/i);
    expect(card('block-drone').when).toMatch(/pad/i);
    expect(card('block-drone').when).toMatch(/warehouse/i);
  });

  it('says the same in Spanish, card by card, with nothing stale', () => {
    const es = cardsIn('es');
    expect(es.map((c) => c.id)).toEqual(CARDS.map((c) => c.id));
    for (const id of ['coder', 'reviewer', 'solomon']) expect(card(id, es).when).toMatch(/cabina/i);
    for (const c of es) expect(text(c)).not.toMatch(/Brota de Karajan|fundirse en Karajan|Sin agente|esquina delantera derecha/i);
    expect(card('sentinel', es).when).toMatch(/rayo/i);
    expect(card('wall-drone', es).when).toMatch(/plataforma/i);
    expect(card('block-drone', es).name).toBe('Dron de bloques');
    expect(card('block-drone', es).when).toMatch(/plataforma/i);
    for (const c of es) expect(text(c)).not.toMatch(/grúa|gancho/i);
  });
});
