// KJC-TSK-1935 (the maintainer, 2026-12-14, ADR 0081 phase 1): what does not move inside a part of the
// stage is drawn as one mesh per material, not one per box. Fewer draw calls, the same picture: the
// material object is kept, so dimming, fading and colouring the part still work.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { mergeByMaterial } from '../public/stage/merge-static.js';
// The same module the stage's bare `three` resolves to (vitest.config.js aliases it).
import * as THREE from '../public/stage/three-stage.min.js';

const box = (material, { x = 0, y = 0, z = 0, size = 1, shadow = false } = {}) => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(size, size, size), material);
  mesh.position.set(x, y, z);
  mesh.castShadow = shadow;
  return mesh;
};
const meshesOf = (root) => {
  const found = [];
  root.traverse((o) => { if (o.isMesh) found.push(o); });
  return found;
};
const boundsOf = (root) => {
  root.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(root);
};

describe('merging the still meshes of a part', () => {
  it('draws the meshes that share a material as one, with all their vertices, where they were', () => {
    const wood = new THREE.MeshStandardMaterial();
    const part = new THREE.Group();
    const desk = new THREE.Group();
    desk.position.set(2, 0, 1);
    desk.rotation.y = Math.PI / 3;
    desk.add(box(wood, { y: 1 }), box(wood, { x: 0.4, size: 0.2 }), box(wood, { x: -0.4, size: 0.2 }));
    part.add(desk, box(wood, { x: -3, z: 2 }));
    part.position.set(5, 0, -4); // the part itself may stand anywhere
    const before = boundsOf(part);
    const vertices = meshesOf(part).reduce((n, m) => n + m.geometry.attributes.position.count, 0);
    mergeByMaterial(part);
    const after = meshesOf(part);
    expect(after).toHaveLength(1);
    expect(after[0].material).toBe(wood);
    expect(after[0].geometry.attributes.position.count).toBe(vertices);
    const merged = boundsOf(part);
    for (const k of ['min', 'max']) for (const axis of ['x', 'y', 'z']) expect(merged[k][axis]).toBeCloseTo(before[k][axis], 5);
  });

  it('keeps one mesh per material, each with its own material object', () => {
    const wood = new THREE.MeshStandardMaterial();
    const steel = new THREE.MeshStandardMaterial();
    const part = new THREE.Group();
    part.add(box(wood), box(wood, { x: 1 }), box(steel, { x: 2 }), box(steel, { x: 3 }));
    mergeByMaterial(part);
    const materials = meshesOf(part).map((m) => m.material);
    expect(materials).toHaveLength(2);
    expect(new Set(materials)).toEqual(new Set([wood, steel]));
  });

  it('keeps the shadows as they were: meshes that cast one are not merged with meshes that do not', () => {
    const wood = new THREE.MeshStandardMaterial();
    const part = new THREE.Group();
    part.add(box(wood, { shadow: true }), box(wood, { x: 1, shadow: true }), box(wood, { x: 2 }), box(wood, { x: 3 }));
    mergeByMaterial(part);
    const meshes = meshesOf(part);
    expect(meshes).toHaveLength(2);
    expect(meshes.map((m) => m.castShadow).toSorted()).toEqual([false, true]);
  });

  it('leaves a mesh alone when no other shares its material', () => {
    const lonely = box(new THREE.MeshStandardMaterial());
    const part = new THREE.Group();
    part.add(lonely);
    mergeByMaterial(part);
    expect(meshesOf(part)).toEqual([lonely]);
  });

  it('returns how many draw calls it saved', () => {
    const wood = new THREE.MeshStandardMaterial();
    const part = new THREE.Group();
    part.add(box(wood), box(wood, { x: 1 }), box(wood, { x: 2 }));
    expect(mergeByMaterial(part)).toBe(2);
  });
});

describe('the workshops', () => {
  const hall = readFileSync(new URL('../public/stage/hall.js', import.meta.url), 'utf8');

  it('draw their desks, which never move inside the workshop, merged by material', () => {
    expect(hall).toMatch(/from '\.\/merge-static\.js'/);
    expect(hall).toMatch(/mergeByMaterial\(/);
  });
});
