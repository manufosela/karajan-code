// KJC-TSK-1849 (the maintainer, 2026-11-29, seen from above): "donde está, pero muévelo hacia abajo".
// The rack stays right of the hall and still grows to the back, but its first bay comes forward until
// its front is level with the front of the last workshop row, so no empty space is left beside them.
import { describe, expect, it } from 'vitest';

import { craneParkAt } from '../public/stage/crane.js';
import { WORKSHOP, workshopAt } from '../public/stage/layout.js';
import { RACK, rackFront, rackSpot } from '../public/stage/warehouse.js';

const COUNTS = [1, 2, 3, 4, 5, 9];
// KJC-TSK-1857: with one row of workshops, level with where the second row would end.
const workshopsFront = (n) => workshopAt(Math.max(n, 3) - 1, n).z + WORKSHOP.depth / 2;

describe('the warehouse brought forward', () => {
  it('the front of its first bay is level with the front of the last workshop row', () => {
    for (const n of COUNTS) {
      expect(rackFront(n)).toBeCloseTo(workshopsFront(n));
      for (let i = 0; i < RACK.high; i += 1) expect(rackSpot(i, n).z).toBeCloseTo(workshopsFront(n) - RACK.d / 2);
    }
  });

  it('each further bay goes one bay deeper to the back', () => {
    for (const n of COUNTS) {
      expect(rackSpot(RACK.high, n).z).toBeCloseTo(rackSpot(0, n).z - RACK.bay);
      expect(rackSpot(3 * RACK.high, n).z).toBeCloseTo(rackSpot(0, n).z - 3 * RACK.bay);
    }
  });

  it('the crane parks its hook over the first bay', () => {
    for (const n of COUNTS) expect(craneParkAt(n)).toMatchObject({ x: rackSpot(0, n).x, z: rackSpot(0, n).z });
  });
});
