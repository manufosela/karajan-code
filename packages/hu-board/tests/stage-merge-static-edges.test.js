// KJC-TSK-1935: edge cases of mergeByMaterial that the main suite does not cover.
import { describe, expect, it } from 'vitest';

import { mergeByMaterial } from '../public/stage/merge-static.js';
// The same module the stage's bare `three` resolves to (vitest.config.js aliases it).
import * as THREE from '../public/stage/three-stage.min.js';

const meshes = (root) => {
  const found = [];
  root.traverse((o) => { if (o.isMesh) found.push(o); });
  return found;
};

describe('mergeByMaterial edge cases', () => {
  it('merges non-indexed geometries, generating their indices', () => {
    const material = new THREE.MeshStandardMaterial();
    const part = new THREE.Group();
    for (const x of [0, 2]) {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1).toNonIndexed(), material);
      mesh.position.x = x;
      part.add(mesh);
    }
    expect(mergeByMaterial(part)).toBe(1);
    const [merged] = meshes(part);
    expect(merged.geometry.attributes.position.count).toBe(72);
    expect(merged.geometry.index.count).toBe(72);
  });

  it('leaves a group alone when its geometries do not share attribute names', () => {
    const material = new THREE.MeshStandardMaterial();
    const part = new THREE.Group();
    const bare = new THREE.BoxGeometry(1, 1, 1);
    bare.deleteAttribute('uv');
    part.add(new THREE.Mesh(bare, material), new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material));
    expect(mergeByMaterial(part)).toBe(0);
    expect(meshes(part)).toHaveLength(2);
  });

  it('never disposes a material', () => {
    const material = new THREE.MeshStandardMaterial();
    let disposed = false;
    material.addEventListener('dispose', () => { disposed = true; });
    const part = new THREE.Group();
    part.add(new THREE.Mesh(new THREE.BoxGeometry(), material), new THREE.Mesh(new THREE.BoxGeometry(), material));
    mergeByMaterial(part);
    expect(disposed).toBe(false);
  });
});
