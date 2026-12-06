// KJC-TSK-1462 (ADR 0050, point 3): a card in progress stays over its lane's bench.
import { describe, expect, it } from 'vitest';

import { BENCH_NOTE, NOTE_GAP, benchSpots, noteSpotOf } from '../public/stage/bench-notes-layout.js';
import { WORKSHOP } from '../public/stage/layout.js';

const xOf = (lane) => ({ main: 0, 'feat-x': 10 })[lane];
const card = (id, lane, status = 'running') => ({ id, lane, status, title: id, at: 'x' });

describe('benchSpots', () => {
  it('puts each card in progress at the front of its lane\'s pad (KJC-TSK-1860)', () => {
    expect(benchSpots([card('HU-1', 'feat-x'), card('HU-2', 'main', 'pending'), card('HU-3', 'main', 'done')], xOf, new Set()))
      .toEqual([{ id: 'HU-1', x: 10 + BENCH_NOTE.right, z: WORKSHOP.z + BENCH_NOTE.dz }]);
  });

  it('lays two cards of one lane side by side, the last one at the right', () => {
    const spots = benchSpots([card('HU-1', 'main'), card('HU-2', 'main')], xOf, new Set());
    expect(spots.map((s) => s.x)).toEqual([BENCH_NOTE.right - NOTE_GAP, BENCH_NOTE.right]);
  });

  it('a card a robot still carries is not on the bench yet', () => {
    expect(benchSpots([card('HU-1', 'main')], xOf, new Set(['HU-1']))).toEqual([]);
  });

  // KJC-BUG-0701 (the maintainer, 2026-12-05: «el dron recoge una tarjeta cerrada de la nada»): a card
  // closed (or new) waits on its bench until the wall drone comes and takes it, whatever its status.
  it('a card the wall drone has yet to pick up stays on its bench, closed or new', () => {
    const waiting = new Set(['HU-3', 'HU-2']);
    const spots = benchSpots([card('HU-3', 'main', 'done'), card('HU-2', 'feat-x', 'pending'), card('HU-4', 'main', 'done')], xOf, new Set(), undefined, waiting);
    expect(spots).toEqual([
      { id: 'HU-3', x: BENCH_NOTE.right, z: WORKSHOP.z + BENCH_NOTE.dz },
      { id: 'HU-2', x: 10 + BENCH_NOTE.right, z: WORKSHOP.z + BENCH_NOTE.dz },
    ]);
    // The stage names every card with an errand as carried; one still waiting for the drone stays.
    expect(benchSpots([card('HU-3', 'main', 'done')], xOf, new Set(['HU-3']), undefined, new Set(['HU-3']))).toHaveLength(1);
  });

  // KJC-BUG-0701 (codex, kj review): the wall drone takes a card where its note is, and leaves one where its note will be.
  it('says where the wall drone takes a waiting card and where it leaves a started one, by the bench layout', () => {
    const cards = [card('HU-1', 'main'), card('HU-2', 'main', 'done'), card('HU-5', 'main')];
    const waiting = new Set(['HU-2']);
    const carried = new Set(['HU-2', 'HU-5']);
    const now = benchSpots(cards, xOf, carried, undefined, waiting);
    expect(noteSpotOf({ id: 'HU-2', lane: 'main', out: true }, { cards, xOf, carried, waiting })).toEqual(now.find((s) => s.id === 'HU-2'));
    const landed = benchSpots(cards, xOf, new Set(['HU-2']), undefined, waiting).find((s) => s.id === 'HU-5');
    expect(noteSpotOf({ id: 'HU-5', lane: 'main', out: false }, { cards, xOf, carried, waiting })).toEqual(landed);
    expect(noteSpotOf({ id: 'HU-9', lane: 'main', out: true }, { cards, xOf, carried, waiting })).toBeNull();
  });
});
