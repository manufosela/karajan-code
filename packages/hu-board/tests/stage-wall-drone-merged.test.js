// KJC-TSK-1947 (ADR 0081 phase 2): the wall drone draws what never moves inside it (its Karajan head,
// trim ring, gripper, spokes and guards) as one mesh per material, through merge-static.js, and keeps
// its four blades apart so they spin. The same triangles in the same place: only the draw calls drop.
import { afterEach, describe, expect, it, vi } from 'vitest';

import * as THREE from '../public/stage/three-stage.min.js';

const DRONE = '../public/stage/wall-drone-mesh.js';
const MERGE = '../public/stage/merge-static.js';
const ROLES = '../public/stage/role-merge.js';

/** The drone as built, merged or with both merges turned into no-ops (the drone before any merge, KJC-TSK-1975). */
const build = async (merged) => {
  vi.resetModules();
  if (merged) {
    vi.doUnmock(MERGE);
    vi.doUnmock(ROLES);
  } else {
    vi.doMock(MERGE, async (original) => ({ ...(await original()), mergeByMaterial: () => 0 }));
    vi.doMock(ROLES, () => ({ mergeByRole: () => 0 }));
  }
  const { createWallDrone } = await import(DRONE);
  const drone = createWallDrone(new THREE.Group(), { pad: false });
  drone.group.updateMatrixWorld(true);
  return drone;
};
const meshesOf = (root) => {
  const found = [];
  root.traverse((o) => { if (o.isMesh) found.push(o); });
  return found;
};
const triangles = (mesh) => (mesh.geometry.index ? mesh.geometry.index.count : mesh.geometry.attributes.position.count) / 3;
const total = (root) => meshesOf(root).reduce((n, m) => n + triangles(m), 0);

afterEach(() => {
  vi.doUnmock(MERGE);
  vi.doUnmock(ROLES);
});

describe('the merged wall drone', () => {
  it('draws one mesh per material plus its four blades, far fewer than before', async () => {
    const before = meshesOf((await build(false)).group);
    const after = meshesOf((await build(true)).group);
    const materials = new Set(before.map((m) => m.material.name || m.material.uuid)).size;
    expect(before.length).toBeGreaterThan(20);
    expect(after.length).toBeLessThanOrEqual(materials + 4);
    expect(after.length).toBeLessThan(before.length / 2);
  });

  it('keeps every triangle, in the same place', async () => {
    const before = (await build(false)).group;
    const after = (await build(true)).group;
    expect(total(after)).toBe(total(before));
    const a = new THREE.Box3().setFromObject(before, true);
    const b = new THREE.Box3().setFromObject(after, true);
    for (const axis of ['x', 'y', 'z']) {
      expect(b.min[axis]).toBeCloseTo(a.min[axis], 4);
      expect(b.max[axis]).toBeCloseTo(a.max[axis], 4);
    }
  });

  it('spins its four blades in flight, each on its own', async () => {
    const drone = await build(true);
    const at = (now) => {
      drone.show({ x: 0, y: 2, z: 0, carrying: null, docked: false }, now);
      return meshesOf(drone.group).filter((m) => Math.abs(m.rotation.y - now / 30) < 1e-9).length;
    };
    expect(at(300)).toBe(4);
    expect(at(600)).toBe(4);
  });
});
