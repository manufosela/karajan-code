// KJC-TSK-1462 (ADR 0050, point 3): a card in progress stays over its lane's bench.
import { describe, expect, it } from 'vitest';

import { BENCH_NOTE, NOTE_GAP, benchSpots } from '../public/stage/bench-notes-layout.js';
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
});
