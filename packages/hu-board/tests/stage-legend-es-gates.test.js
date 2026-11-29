// KJC-TSK-1851 (the maintainer, 2026-11-29): "la traducción de gates por puertas git... ridículo";
// in Spanish the piece is called Gates, untranslated, and no card calls it "puertas".
import { describe, expect, it } from 'vitest';

import { cardsIn } from '../public/stage/legend-es.js';

const es = cardsIn('es');

describe('the Spanish legend says Gates', () => {
  it('the piece is called Gates', () => {
    expect(es.find((card) => card.id === 'gates').name).toBe('Gates');
  });

  it('no card calls the gates "puertas"', () => {
    const text = es.map((card) => [card.name, card.does, card.when, card.calledBy, ...card.marks.flatMap((m) => [m.mark, m.means])].join(' ')).join(' ');
    expect(text).not.toMatch(/puertas/i);
  });
});
