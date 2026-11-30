// KJC-TSK-1857 (the maintainer, 2026-11-29, seen from above): "espacios vacíos inútiles", "sigo viendo
// los bloques mal", "muévelo a ojo y punto". The rack stands right against the workshops, beside them,
// instead of past the mailbox; once its column is full it fills another to its right, so it never
// reaches Karajan's back row nor hides its wall.
import { describe, expect, it } from 'vitest';

import { LINE } from '../public/stage/line-layout.js';
import { WORKSHOP, workshopAt } from '../public/stage/layout.js';
import { RACK, floorFor, rackDepth, rackSpot, rackX } from '../public/stage/warehouse.js';

const COUNTS = [1, 2, 3, 4, 5, 9];
const SLABS = 60;
const spots = (n) => Array.from({ length: SLABS }, (_, i) => rackSpot(i, n));
const right = (n) => Math.max(...Array.from({ length: n }, (_, i) => workshopAt(i, n).x)) + WORKSHOP.width / 2;

describe('the warehouse beside the workshops', () => {
  it('leaves less than a metre and a half between the workshops and the rack', () => {
    for (const n of COUNTS) {
      const gap = rackX(n) - RACK.w / 2 - right(n);
      expect(gap).toBeGreaterThan(0.3);
      expect(gap).toBeLessThan(1.5);
    }
  });

  it('stays in front of the first row, clear of Karajan\'s back row, however many slabs it holds', () => {
    for (const n of COUNTS) {
      for (const { z } of spots(n)) {
        expect(z - RACK.d / 2).toBeGreaterThanOrEqual(WORKSHOP.z + WORKSHOP.depth / 2);
        expect(z - RACK.d / 2).toBeGreaterThan(LINE.z + 4);
      }
    }
  });

  it('fills a full column, then the next one to its right, with room for the crane\'s mast between', () => {
    for (const n of COUNTS) {
      const perColumn = rackDepth(n) * RACK.high;
      expect(rackDepth(n)).toBeGreaterThanOrEqual(4);
      expect(rackSpot(perColumn - 1, n).x).toBeCloseTo(rackX(n));
      expect(rackSpot(perColumn, n).x - rackX(n) - RACK.w).toBeGreaterThan(1.2);
      expect(rackSpot(perColumn, n).z).toBeCloseTo(rackSpot(0, n).z);
      expect(new Set(spots(n).map((s) => [s.x, s.y, s.z].map((v) => v.toFixed(3)).join())).size).toBe(SLABS);
    }
  });

  it('lays the floor under all of it', () => {
    for (const n of COUNTS) {
      const floor = floorFor(n);
      for (const { x, z } of spots(n)) {
        expect(x + RACK.w / 2).toBeLessThan(floor.x + floor.width / 2);
        expect(z + RACK.d / 2).toBeLessThan(floor.z + floor.depth / 2);
      }
    }
  });
});
