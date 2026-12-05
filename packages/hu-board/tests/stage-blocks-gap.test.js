// KJC-TSK-1878 (the maintainer, 2026-12-05: «Los bloques están demasiado pegados a la linea de muñecos»):
// the back edge of the first row of workshops stays at least 2 m in front of Karajan's row of pieces.
import { describe, expect, it } from 'vitest';

import { WORKSHOP, workshopAt } from '../public/stage/layout.js';
import { LINE } from '../public/stage/line-layout.js';

describe('the work blocks and the row of pieces', () => {
  it('leave at least 2 m of floor between them, whatever the number of lanes', () => {
    for (const n of [1, 2, 4, 12]) {
      const backEdge = workshopAt(0, n).z - WORKSHOP.depth / 2;
      expect(backEdge - LINE.z).toBeGreaterThanOrEqual(2);
    }
  });
});
