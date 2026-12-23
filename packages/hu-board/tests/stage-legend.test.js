// KJC-TSK-1616 (asked by the maintainer on 2026-11-14): "a legend of the characters: a button in
// the factory that presents them all, what they do, when they come out, when they are called,
// what their colour, their halo, their backpack and the black line on their head mean. A bit
// like collectable cards."
import { describe, expect, it } from 'vitest';

import { CARDS, KINDS, legendSections } from '../public/stage/legend.js';
import { cardsIn } from '../public/stage/legend-es.js';
import { STATIONS } from '../public/stage/layout.js';
import { TEAMMATE, recipeOf } from '../public/stage/portrait-recipes.js';

const byId = Object.fromEntries(CARDS.map((card) => [card.id, card]));

describe('the cast legend', () => {
  it('one card per character, each with its name, its kind, and what it does, when it comes out and who calls it', () => {
    expect(new Set(CARDS.map((c) => c.id)).size).toBe(CARDS.length);
    for (const card of CARDS) {
      expect(Object.keys(KINDS)).toContain(card.kind);
      for (const field of ['name', 'does', 'when', 'calledBy']) expect(card[field], `${card.id}.${field}`).toMatch(/\S/);
      for (const mark of card.marks) {
        expect(mark.mark).toMatch(/\S/);
        expect(mark.means).toMatch(/\S/);
      }
    }
  });

  it('every piece of the method at its post has its card', () => {
    for (const id of STATIONS) expect(byId[id], id).toBeDefined();
  });

  it('every agent the factory draws has its card: the host, a teammate\'s host, the coder, Solomon and a subagent', () => {
    for (const id of ['host', 'teammate', 'coder', 'solomon', 'subagent']) expect(byId[id]?.kind, id).toBe('agent');
  });

  // KJC-TSK-1832: the wall drone carries the cards; the couriers are gone.
  it('the crew and the things of the hall have theirs: Karajan, kaRAGan, kaWATCHan, atril, the wall drone, the mailbox and the release', () => {
    for (const id of ['conductor', 'rag', 'watch', 'atril', 'wall-drone', 'mailbox', 'wall', 'release', 'drone']) expect(byId[id], id).toBeDefined();
    expect(byId.courier).toBeUndefined();
  });

  // KJC-TSK-1641 (the maintainer, 2026-11-15): "a pipeline, so show a plumber?" A gray robot with
  // overalls, a hard hat and a pipe wrench; nothing of any known character (no red cap, no moustache).
  it('the plumber has its card: gray, overalls, hard hat and pipe wrench, and a portrait of its own', () => {
    expect(byId.plumber?.kind).toBe('crew');
    const marks = byId.plumber.marks.map((m) => `${m.mark} ${m.means}`.toLowerCase()).join(' | ');
    for (const word of ['gray', 'overalls', 'hard hat', 'wrench']) expect(marks).toContain(word);
    expect(recipeOf('plumber')).toEqual({ crew: 'plumber' });
  });

  // KJC-TSK-1663 (the maintainer, 2026-11-17): the coffee cart that serves a waiting host.
  it('the coffee cart has its card, says a cup in hand means waiting, and has a portrait of its own', () => {
    expect(byId.coffee?.kind).toBe('crew');
    // KJC-TSK-1688 (the maintainer, 2026-11-18): dressed as a waiter, bow tie and towel.
    expect(byId.coffee.marks.map((m) => m.mark)).toEqual(['Bow tie and towel', 'Cup in hand', 'Cup on the desk']);
    expect(recipeOf('coffee')).toEqual({ crew: 'coffee' });
  });

  // KJC-TSK-1813 (the maintainer, 2026-11-27): one cart, only for a wait that lasts, the cup left on the desk.
  it('the coffee cart\'s card says it comes after two minutes of waiting and takes the cup from the desk', () => {
    expect(byId.coffee.when).toMatch(/two minutes/);
    const es = cardsIn('es').find((c) => c.id === 'coffee');
    expect(es.when).toMatch(/dos minutos/);
    expect(es.marks.map((m) => m.mark)).toContain('Taza en la mesa');
  });

  // KJC-TSK-1646 (the maintainer, 2026-11-15): "remove those posts, I don't know what they are and
  // they get in the way". A commit lights the workshop's back edge instead.
  it('the git gates\' card says a commit lights the back edge of the lane\'s workshop', () => {
    expect(byId.gates.when).toMatch(/back edge/);
    expect(cardsIn('es').find((c) => c.id === 'gates').when).toMatch(/borde trasero/);
  });

  it('says the block drone rests on its pad on top of the warehouse in both languages', () => {
    expect(byId['block-drone'].when.split(';')[0]).toMatch(/(?:on top|roof|atop).*warehouse|warehouse.*(?:roof|top)/i);
    expect(byId['block-drone'].when).toMatch(/pad/i);
    const spanish = cardsIn('es').find((card) => card.id === 'block-drone').when;
    expect(spanish.split(';')[0]).toMatch(/(?:encima|sobre|tejado|techo).*almacén|almacén.*(?:tejado|techo)/i);
    expect(spanish).toMatch(/plataforma/i);
  });

  it('the host\'s card tells its colour, its hologram, its backpack and its waiting label', () => {
    const marks = byId.host.marks.map((m) => m.mark.toLowerCase()).join(' | ');
    for (const word of ['colour', 'backpack', 'label']) expect(marks).toContain(word);
  });

  it('describes agent backpacks without retired adornments in both languages', () => {
    for (const cards of [CARDS, cardsIn('es')]) {
      for (const card of cards.filter((entry) => entry.kind === 'agent')) {
        expect(JSON.stringify(card)).not.toMatch(/emblem|emblema|hologram|holograma|halo|chest plate|placa del pecho/i);
      }
      const host = cards.find((entry) => entry.id === 'host');
      const backpack = host.marks.find((mark) => /backpack|mochila/i.test(mark.mark));
      expect(backpack.means).toMatch(/colou?r|color/i);
      expect(backpack.means).toMatch(/person|persona/i);
    }
  });

  it('the wardrobe card tells what each model wears on its head, the headphones among them, and what the build means', () => {
    const marks = byId.wardrobe.marks.map((m) => `${m.mark} ${m.means}`.toLowerCase()).join(' | ');
    for (const word of ['fable', 'opus', 'sonnet', 'haiku', 'headphones', 'effort']) expect(marks).toContain(word);
  });
});

// KJC-TSK-1617: the Cast dialog shows the cards in sections, one per kind, in the kinds' order.
describe('legendSections', () => {
  it('one section per kind with cards, in the order of KINDS, each card once and in its own', () => {
    const sections = legendSections(CARDS);
    expect(sections.map((s) => s.kind)).toEqual(Object.keys(KINDS).filter((k) => CARDS.some((c) => c.kind === k)));
    for (const section of sections) {
      expect(section.title).toBe(KINDS[section.kind]);
      for (const card of section.cards) expect(card.kind).toBe(section.kind);
    }
    expect(sections.flatMap((s) => s.cards)).toHaveLength(CARDS.length);
  });

  it('KJC-TSK-1618: every card has a portrait recipe, of the kind its character is drawn with', () => {
    for (const card of CARDS) expect(recipeOf(card.id), card.id).not.toBeNull();
    for (const id of STATIONS) expect(recipeOf(id)).toEqual({ piece: id });
    expect(recipeOf('host')).toMatchObject({ worker: { role: 'host' }, avatar: 'own' });
    expect(recipeOf('teammate')).toMatchObject({ worker: { role: 'host' }, avatar: 'teammate' });
    // The coder wears Sonnet's headphones: the dark band over the head the maintainer asked about.
    expect(recipeOf('coder')).toMatchObject({ worker: { role: 'coder', model: 'sonnet' } });
    expect(recipeOf('wardrobe').wardrobe).toEqual(['fable', 'opus', 'sonnet', 'haiku']);
    expect(recipeOf('nobody')).toBeNull();
  });

  it('KJC-TSK-1618: a teammate\'s portrait wears another person\'s colour', () => {
    expect(TEAMMATE.color).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it('a kind without cards leaves no empty section', () => {
    expect(legendSections([CARDS.find((c) => c.kind === 'thing')]).map((s) => s.kind)).toEqual(['thing']);
  });
});
