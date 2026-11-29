// KJC-TSK-1848 (the maintainer, 2026-11-29): "Si mueves el muro hacia atrás, aprovechamos mejor el
// espacio. Hacia atrás no va a crecer, hacia delante donde pones los bloques de trabajo sí". The
// warehouse's rack starts at the back row (Karajan's line) and its bays go to the back; the crane follows.
import { describe, expect, it } from 'vitest';

import { craneParkAt } from '../public/stage/crane.js';
import { LINE } from '../public/stage/line-layout.js';
import { RACK, rackSpot } from '../public/stage/warehouse.js';

const COUNTS = [1, 2, 5, 9];

describe('the warehouse at the back', () => {
  it('its first bay stands on the back row, whatever the number of workshops', () => {
    for (const n of COUNTS) for (let i = 0; i < RACK.high; i += 1) expect(rackSpot(i, n).z).toBe(LINE.z);
  });

  it('each further bay goes one bay deeper to the back, never towards the workshops', () => {
    for (const n of COUNTS) {
      expect(rackSpot(RACK.high, n).z).toBeCloseTo(LINE.z - RACK.bay);
      expect(rackSpot(3 * RACK.high, n).z).toBeCloseTo(LINE.z - 3 * RACK.bay);
    }
  });

  it('the crane parks its hook over the first bay', () => {
    for (const n of COUNTS) expect(craneParkAt(n)).toMatchObject({ x: rackSpot(0, n).x, z: rackSpot(0, n).z });
  });
});
