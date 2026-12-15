// KJC-TSK-1949 (ADR 0081 phase 2), step 2: a host's model accessory (attire.js: mortarboard, glasses,
// headphones, cap) and Solomon's robe and crown (costume-mesh.js) draw as one mesh per material on the
// head or body they hang from, with every triangle in the same place; changing the accessory still works.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as THREE from '../public/stage/three-stage.min.js';

const MERGE = '../public/stage/merge-static.js';
const context = () => new Proxy({}, { get: (target, key) => target[key] ?? (() => ({ width: 10, addColorStop() {} })) });
beforeEach(() => vi.stubGlobal('document', { createElement: () => ({ getContext: context }) }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock(MERGE);
});

const meshesOf = (root) => {
  const found = [];
  root.traverse((o) => { if (o.isMesh) found.push(o); });
  return found;
};
const triangles = (meshes) => meshes.reduce((n, m) => n + (m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count) / 3, 0);
const box = (meshes) => {
  const b = new THREE.Box3();
  for (const m of meshes) {
    m.updateWorldMatrix(true, false);
    b.union(new THREE.Box3().setFromObject(m, true));
  }
  return b;
};
/** A bare robot: a hover holding a head, as the stage's robots have. */
const bare = () => {
  const root = new THREE.Group();
  const hover = new THREE.Group();
  const head = new THREE.Group();
  head.position.y = 1.8;
  hover.add(head);
  root.add(hover);
  return { root, hover, head };
};
const load = async (merged) => {
  vi.resetModules();
  if (merged) vi.doUnmock(MERGE);
  else vi.doMock(MERGE, async (real) => ({ ...(await real()), mergeByMaterial: () => 0, mergeAdditions: (anchors, fn) => fn() }));
  return { ...(await import('../public/stage/attire.js')), ...(await import('../public/stage/costume-mesh.js')) };
};

describe('the merged host accessories', () => {
  for (const model of ['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']) {
    it(`draws the ${model} accessory as one mesh per material, every triangle in place`, async () => {
      const before = bare();
      (await load(false)).dress(before, { model, effort: 'medium' });
      const after = bare();
      (await load(true)).dress(after, { model, effort: 'medium' });
      const [a, b] = [meshesOf(before.head), meshesOf(after.head)];
      expect(b.length).toBe(new Set(a.map((m) => m.material.color.getHex())).size);
      expect(triangles(b)).toBe(triangles(a));
      const [x, y] = [box(a), box(b)];
      for (const axis of ['x', 'y', 'z']) {
        expect(y.min[axis]).toBeCloseTo(x.min[axis], 4);
        expect(y.max[axis]).toBeCloseTo(x.max[axis], 4);
      }
    });
  }

  it('still swaps the accessory when the model changes', async () => {
    const robot = bare();
    const { dress } = await load(true);
    dress(robot, { model: 'claude-opus-5-5' });
    dress(robot, { model: 'claude-haiku-5-5' });
    expect(meshesOf(robot.head)).toHaveLength(1);
    expect(meshesOf(robot.head)[0].material.color.getHex()).toBe(0x3a7bd5);
  });

  it("draws Solomon's robe on the body and crown on the head as fewer meshes, every triangle in place", async () => {
    const before = bare();
    (await load(false)).wear(before, 'solomon');
    const after = bare();
    (await load(true)).wear(after, 'solomon');
    expect(meshesOf(after.root).length).toBeLessThan(meshesOf(before.root).length);
    expect(triangles(meshesOf(after.head))).toBe(triangles(meshesOf(before.head)));
    expect(triangles(meshesOf(after.root))).toBe(triangles(meshesOf(before.root)));
  });
});
