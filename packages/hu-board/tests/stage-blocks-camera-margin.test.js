// KJC-TSK-1878 (the maintainer, 2026-12-05: «Los bloques están demasiado pegados a la linea de muñecos»):
// the workshops stand 0.3 m further forward, nearer the camera. The default framing must still fit the
// width of the hall at the nearest edge of the first row, or the camera would cut the line short.
import { describe, expect, it } from 'vitest';

import { CAMERA, fitWidth, framingOffset } from '../public/stage/camera-fit.js';
import { WORKSHOP, VIEW_Z } from '../public/stage/layout.js';

const ASPECTS = [16 / 9, 4 / 3, 1];
const COUNTS = [1, 4, 9];

describe('the default framing around the moved work blocks', () => {
  it('still fits the hall width at the nearest edge of the first row', () => {
    const nearestEdgeZ = WORKSHOP.z + WORKSHOP.depth / 2;
    for (const aspect of ASPECTS) {
      for (const n of COUNTS) {
        const width = fitWidth(n);
        const offset = framingOffset(width, aspect);
        const distance = Math.hypot(offset.y, offset.z);
        const depthOfEdge = distance - ((nearestEdgeZ - VIEW_Z) * offset.z) / distance;
        const halfSeen = depthOfEdge * Math.tan((CAMERA.fov / 2) * (Math.PI / 180)) * aspect;
        expect(halfSeen).toBeGreaterThanOrEqual(width / 2);
      }
    }
  });
});
