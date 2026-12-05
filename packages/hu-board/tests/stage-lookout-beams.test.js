// KJC-TSK-1874 (the maintainer, 2026-12-04): "algo como el sentinel con un rayo de otro color". From the lookout
// (KJC-TSK-1873), the Ledger and the Steward shine a beam of their own colour to the workshop of the lane they act
// on, ending green or red by the result, gone in a few seconds: quick, with no walk there and back.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

import { LOOKOUT_BEAM_MS, LOOKOUT_COLOURS, RESULT_COLOURS, lookoutBeamAt, withLookoutBeam } from '../public/stage/lookout-beams.js';
import { LOOKOUT, lookoutAt } from '../public/stage/layout.js';
import { CARDS } from '../public/stage/legend.js';
import { cardsIn } from '../public/stage/legend-es.js';

const live = readFileSync(new URL('../public/stage/live.js', import.meta.url), 'utf8');
const mesh = readFileSync(new URL('../public/stage/sentinel-beam-mesh.js', import.meta.url), 'utf8');
const xOf = (lane) => ({ a: 10, b: 20 })[lane] ?? 0;
const zOf = (lane) => ({ a: 2, b: 4 })[lane] ?? 2;

describe('which beam an event starts', () => {
  it('a Ledger seal, approving unless it denies', () => {
    expect(withLookoutBeam({}, { type: 'ledger-seal', decision: 'allow', lane: 'a' }, 1000)).toEqual({ ledger: { piece: 'ledger', lane: 'a', at: 1000, tone: 'approve' } });
    expect(withLookoutBeam({}, { type: 'ledger-seal', decision: 'deny', lane: 'a' }, 1000).ledger.tone).toBe('refuse');
    expect(withLookoutBeam({}, { type: 'ledger-seal', decision: 'exempt' }, 1000).ledger).toMatchObject({ lane: 'main', tone: 'approve' });
  });

  it('a Steward check with its result; nothing for a run under way, a skipped one or another piece', () => {
    expect(withLookoutBeam({}, { type: 'method-check', piece: 'steward', outcome: 'refuse', lane: 'b' }, 5).steward).toEqual({ piece: 'steward', lane: 'b', at: 5, tone: 'refuse' });
    const beams = {};
    for (const event of [
      { type: 'method-check', piece: 'steward', outcome: 'running', lane: 'b' },
      { type: 'method-check', piece: 'steward', outcome: 'skipped', lane: 'b' },
      { type: 'method-check', piece: 'sonar', outcome: 'pass', lane: 'b' },
      { type: 'review-verdict', verdict: 'approved', lane: 'b' },
    ]) expect(withLookoutBeam(beams, event, 5)).toBe(beams);
  });

  it('a new one of a piece replaces its last, the other piece keeps its own', () => {
    const one = withLookoutBeam({}, { type: 'ledger-seal', decision: 'allow', lane: 'a' }, 0);
    const two = withLookoutBeam(one, { type: 'method-check', piece: 'steward', outcome: 'pass', lane: 'b' }, 10);
    expect(two.ledger).toBe(one.ledger);
    expect(withLookoutBeam(two, { type: 'ledger-seal', decision: 'deny', lane: 'b' }, 20).ledger).toMatchObject({ lane: 'b', at: 20 });
  });
});

describe('the beam at a moment', () => {
  const beam = { piece: 'steward', lane: 'a', at: 1000, tone: 'refuse' };

  it("goes from the piece's eyes on the lookout to the lane's workshop", () => {
    const shown = lookoutBeamAt(beam, 1000 + LOOKOUT_BEAM_MS / 4, xOf, zOf);
    expect(shown.from.x).toBeCloseTo(lookoutAt('steward').x);
    expect(shown.from.z).toBeCloseTo(lookoutAt('steward').z);
    expect(shown.from.y).toBeGreaterThan(LOOKOUT.height);
    expect(shown.to).toMatchObject({ x: 10, z: 2 });
    expect(shown.strength).toBeGreaterThan(0);
  });

  it('is its own colour first, then green or red by the result, then gone', () => {
    expect(lookoutBeamAt(beam, 1000 + LOOKOUT_BEAM_MS / 4, xOf, zOf).color).toBe(LOOKOUT_COLOURS.steward);
    expect(lookoutBeamAt(beam, 1000 + (3 * LOOKOUT_BEAM_MS) / 4, xOf, zOf).color).toBe(RESULT_COLOURS.refuse);
    expect(lookoutBeamAt({ ...beam, piece: 'ledger', tone: 'approve' }, 1000 + (3 * LOOKOUT_BEAM_MS) / 4, xOf, zOf).color).toBe(RESULT_COLOURS.approve);
    expect(lookoutBeamAt(beam, 1000 + LOOKOUT_BEAM_MS, xOf, zOf)).toBeNull();
    expect(lookoutBeamAt(beam, 999, xOf, zOf)).toBeNull();
    expect(lookoutBeamAt(undefined, 1000, xOf, zOf)).toBeNull();
  });

  it('the Ledger amber and the Steward purple, as their plinths', () => {
    expect(LOOKOUT_COLOURS).toEqual({ ledger: 0xe8b04b, steward: 0xb07cd8 });
  });
});

describe('the scene draws them', () => {
  it("with the Sentinel's beam mesh in the beam's own colour", () => {
    expect(mesh).toMatch(/beam\.color \?\?/);
    expect(live).toMatch(/withLookoutBeam\(/);
    expect(live).toMatch(/lookoutBeamAt\(/);
  });

  it('and the legend tells the beams, in English and Spanish', () => {
    const when = (cards, id) => cards.find((c) => c.id === id).when.toLowerCase();
    expect(when(CARDS, 'ledger')).toMatch(/beam.*amber|amber.*beam/);
    expect(when(CARDS, 'steward')).toMatch(/beam.*purple|purple.*beam/);
    expect(when(cardsIn('es'), 'ledger')).toMatch(/rayo.*ámbar|ámbar.*rayo/);
    expect(when(cardsIn('es'), 'steward')).toMatch(/rayo.*morado|morado.*rayo/);
  });
});
