// KJC-TSK-1935: mergeByMaterial returns the draw calls saved summed over every material group.
// Added with the split into groupMeshes and mergeGroup; the existing tests do not pin this count.
import { describe, expect, it } from 'vitest';

import { mergeByMaterial } from '../public/stage/merge-static.js';
// The same module the stage's bare `three` resolves to (vitest.config.js aliases it).
import * as THREE from '../public/stage/three-stage.min.js';

const box = (material, x) => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material);
  mesh.position.set(x, 0, 0);
  return mesh;
};

describe('the draw calls saved by merging', () => {
  it('sums the saved calls of every material group and counts a lone mesh as none', () => {
    const wood = new THREE.MeshStandardMaterial();
    const steel = new THREE.MeshStandardMaterial();
    const paint = new THREE.MeshStandardMaterial();
    const part = new THREE.Group();
    part.add(box(wood, 0), box(wood, 2), box(wood, 4));
    part.add(box(steel, 0), box(steel, 2));
    part.add(box(paint, 0));
    expect(mergeByMaterial(part)).toBe(2 + 1);
  });
});
