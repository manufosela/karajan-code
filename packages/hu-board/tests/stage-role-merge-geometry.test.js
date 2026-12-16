// KJC-TSK-1970 (ADR 0081): what the merged geometry carries, and that the merged meshes' geometries are freed.
import { describe, expect, it, vi } from 'vitest';
import * as THREE from '../public/stage/three-stage.min.js';

import { mergeByRole } from '../public/stage/role-merge.js';

const box = (color) => new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color }));

describe('mergeByRole geometry', () => {
  it('carries position, normal and role only, and disposes the geometries it replaced', () => {
    const root = new THREE.Group();
    const parts = [box(0x111111), box(0x222222)];
    const freed = parts.map((part) => vi.spyOn(part.geometry, 'dispose'));
    root.add(...parts);
    mergeByRole(root, parts);
    const [merged] = root.children;
    expect(Object.keys(merged.geometry.attributes).toSorted()).toEqual(['normal', 'position', 'role']);
    expect(merged.geometry.attributes.role.array).toBeInstanceOf(Float32Array);
    for (const dispose of freed) expect(dispose).toHaveBeenCalledOnce();
  });
});
