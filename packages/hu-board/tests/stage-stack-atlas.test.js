// KJC-TSK-1948 (ADR 0081 phase 2): the stack of finished workshops is one mesh with one texture, an
// atlas holding every block's HU in a cell of its own; each block's faces map to its own cell. Same
// blocks in the same places as one mesh per block did, so the stack costs one draw call, not one per lane.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { STACK, stackSpot } from '../public/stage/finished-stack.js';
import { createStack } from '../public/stage/stack-mesh.js';
import * as THREE from '../public/stage/three-stage.min.js';

let painted;
const context = () => {
  const ctx = { fillText: (text) => painted.push(text), measureText: () => ({ width: 10 }) };
  return new Proxy(ctx, { get: (target, key) => target[key] ?? (() => {}), set: (target, key, value) => { target[key] = value; return true; } });
};
beforeEach(() => {
  painted = [];
  vi.stubGlobal('document', { createElement: () => ({ getContext: context }) });
});
afterEach(() => vi.unstubAllGlobals());

const blocks = (n) => Array.from({ length: n }, (_, i) => ({ lane: `lane-${i}`, label: `HU-${5000 + i}` }));
const meshesOf = (root) => {
  const found = [];
  root.traverse((o) => { if (o.isMesh) found.push(o); });
  return found;
};
const shown = (list, n) => {
  const scene = new THREE.Group();
  const stack = createStack(scene);
  stack.show(list, n);
  scene.updateMatrixWorld(true);
  return { scene, stack };
};
/** The UV rectangle of block i: BoxGeometry has 24 vertices, merged in block order. */
const cellOf = (mesh, i) => {
  const uv = mesh.geometry.attributes.uv;
  const us = [];
  const vs = [];
  for (let k = i * 24; k < (i + 1) * 24; k++) { us.push(uv.getX(k)); vs.push(uv.getY(k)); }
  return { u0: Math.min(...us), u1: Math.max(...us), v0: Math.min(...vs), v1: Math.max(...vs) };
};

describe('the stack of finished workshops in one mesh', () => {
  it('draws every block in one mesh with one texture, casting its shadow', () => {
    const { scene } = shown(blocks(9), 3);
    const meshes = meshesOf(scene);
    expect(meshes).toHaveLength(1);
    expect(meshes[0].material.map).toBeTruthy();
    expect(meshes[0].castShadow).toBe(true);
    const triangles = meshes[0].geometry.index ? meshes[0].geometry.index.count / 3 : meshes[0].geometry.attributes.position.count / 3;
    expect(triangles).toBe(9 * 12);
  });

  it('paints every block label once, and nothing when the stack is empty', () => {
    shown(blocks(5), 2);
    expect(painted.toSorted()).toEqual(blocks(5).map((b) => b.label).toSorted());
    painted = [];
    const { scene } = shown([], 1);
    expect(meshesOf(scene)).toHaveLength(0);
    expect(painted).toEqual([]);
  });

  it('stands each block where stackSpot puts it', () => {
    const list = blocks(7);
    const { scene } = shown(list, 2);
    const built = new THREE.Box3().setFromObject(scene, true);
    const want = new THREE.Box3();
    list.forEach((_, i) => {
      const at = stackSpot(i, 2);
      const half = STACK.size / 2;
      want.expandByPoint(new THREE.Vector3(at.x - half, at.y - half, at.z - half));
      want.expandByPoint(new THREE.Vector3(at.x + half, at.y + half, at.z + half));
    });
    for (const axis of ['x', 'y', 'z']) {
      expect(built.min[axis]).toBeCloseTo(want.min[axis], 4);
      expect(built.max[axis]).toBeCloseTo(want.max[axis], 4);
    }
  });

  it('maps each block to its own cell of the atlas, inside the texture, never overlapping another', () => {
    const { scene } = shown(blocks(6), 2);
    const [mesh] = meshesOf(scene);
    const cells = [0, 1, 2, 3, 4, 5].map((i) => cellOf(mesh, i));
    for (const c of cells) {
      expect(c.u0).toBeGreaterThanOrEqual(0);
      expect(c.v0).toBeGreaterThanOrEqual(0);
      expect(c.u1).toBeLessThanOrEqual(1);
      expect(c.v1).toBeLessThanOrEqual(1);
      expect(c.u1 - c.u0).toBeGreaterThan(0);
    }
    for (let a = 0; a < cells.length; a++) {
      for (let b = a + 1; b < cells.length; b++) {
        const apart = cells[a].u1 <= cells[b].u0 || cells[b].u1 <= cells[a].u0 || cells[a].v1 <= cells[b].v0 || cells[b].v1 <= cells[a].v0;
        expect(apart, `${a} ${b}`).toBe(true);
      }
    }
  });

  it('frees the old mesh, material and texture when it restacks, and not when nothing changed', () => {
    const scene = new THREE.Group();
    const stack = createStack(scene);
    stack.show(blocks(4), 2);
    const [old] = meshesOf(scene);
    const freed = new Set();
    for (const thing of [old.geometry, old.material, old.material.map]) thing.addEventListener('dispose', () => freed.add(thing));
    stack.show(blocks(4), 2);
    expect(freed.size).toBe(0);
    stack.show(blocks(5), 2);
    expect(freed).toEqual(new Set([old.geometry, old.material, old.material.map]));
    expect(meshesOf(scene)).toHaveLength(1);
  });
});
