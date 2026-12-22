// KJC-TSK-1935 (the maintainer, 2026-12-14, ADR 0081 phase 1, step 2): the props that never move inside
// themselves are drawn as one mesh per material: the lookout, the release table and the warehouse. A
// warehouse slab keeps its name on its top and front, but its other four faces share one material
// with every other slab, so the whole shelf of sides is a single draw.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LOOKOUT } from '../public/stage/layout.js';
import { createLookout } from '../public/stage/lookout.js';
import { createReleaseTable } from '../public/stage/release-table.js';
import { RACK, rackSpot } from '../public/stage/warehouse.js';
import { createRack } from '../public/stage/warehouse-rack.js';
// The same module the stage's bare `three` resolves to (vitest.config.js aliases it).
import * as THREE from '../public/stage/three-stage.min.js';

// Node has no canvas: the labels paint on a context that accepts anything.
const context = () => new Proxy({}, { get: (target, key) => target[key] ?? (() => ({ width: 10 })) });
beforeEach(() => vi.stubGlobal('document', { createElement: () => ({ getContext: context }) }));
afterEach(() => vi.unstubAllGlobals());

const meshes = (root) => {
  const found = [];
  root.traverse((o) => { if (o.isMesh) found.push(o); });
  return found;
};
/** What three draws: one call per mesh, one per geometry group when the mesh has several materials. */
const drawCalls = (root) => meshes(root).reduce((n, m) => n + (Array.isArray(m.material) ? m.geometry.groups.length : 1), 0);
const triangles = (root) => meshes(root).reduce((n, m) => n + m.geometry.index.count / 3, 0);
/** The normals of the vertices a mesh's triangles use, as "x,y,z" strings. */
const usedNormals = (mesh) => new Set(Array.from(mesh.geometry.index.array, (i) => {
  const n = mesh.geometry.attributes.normal;
  return [n.getX(i), n.getY(i), n.getZ(i)].map((v) => Math.round(v) + 0).join(',');
}));

describe('the lookout', () => {
  it('is one dark mesh casting and taking shadows, its deck, rail and four legs where they were', () => {
    const lookout = createLookout();
    expect(drawCalls(lookout)).toBe(1);
    const [mesh] = meshes(lookout);
    expect(mesh.castShadow).toBe(true);
    expect(mesh.receiveShadow).toBe(true);
    expect(triangles(lookout)).toBe(6 * 12);
    const bounds = new THREE.Box3().setFromObject(lookout);
    expect(bounds.min.y).toBeCloseTo(0);
    expect(bounds.max.y).toBeCloseTo(LOOKOUT.height + 0.22);
    expect(bounds.max.x - bounds.min.x).toBeCloseTo(LOOKOUT.width);
    expect(bounds.max.z - bounds.min.z).toBeCloseTo(LOOKOUT.depth);
  });
});

describe('the release table', () => {
  it('draws its top and four legs as one wooden mesh, the sign and the pile apart', () => {
    const parent = new THREE.Group();
    const table = createReleaseTable(parent);
    const wooden = meshes(table.group).filter((m) => m.material.color?.getHex() === 0x5a4632);
    expect(wooden).toHaveLength(1);
    expect(wooden[0].geometry.index.count / 3).toBe(5 * 12);
    const bounds = new THREE.Box3().setFromBufferAttribute(wooden[0].geometry.attributes.position);
    expect(bounds.min.y).toBeCloseTo(0);
    expect(bounds.max.y).toBeCloseTo(0.79);
    expect(bounds.max.x - bounds.min.x).toBeCloseTo(1.6);
    table.show([{ id: 'KJC-TSK-0001' }, { id: 'KJC-TSK-0002' }], null);
    // KJC-TSK-1948: the whole pile of notes is one mesh on the label atlas.
    expect(drawCalls(table.group)).toBe(1 + 1 + 1);
  });
});

describe('the warehouse', () => {
  const lanes = (filled) => Array.from({ length: RACK.high * RACK.deep }, (_, i) => (i < filled ? `HU-${100 + i}` : null));

  // KJC-TSK-1948: every slab's name in one atlas, so all the labelled faces are one more draw call.
  it('draws its shelves once, every slab side once, and every labelled face once', () => {
    const scene = new THREE.Scene();
    createRack(scene).show(lanes(24));
    expect(drawCalls(scene)).toBe(1 + 1 + 1);
    expect(triangles(scene)).toBeGreaterThan((RACK.high + 2) * 12 + 24 * 12);
  });

  it('keeps each name on the top and the front of its slab, where the slab stands', () => {
    const scene = new THREE.Scene();
    createRack(scene).show(lanes(3));
    const named = meshes(scene).filter((m) => m.material.map);
    expect(named).toHaveLength(1);
    const [mesh] = named;
    expect(usedNormals(mesh)).toEqual(new Set(['0,1,0', '0,0,1']));
    // The faces of slab i sit inside the box of the slab at rackSpot(i), and reach its top and front.
    const position = mesh.geometry.attributes.position;
    const used = [...new Set(mesh.geometry.index.array)];
    [0, 1, 2].forEach((i) => {
      const at = rackSpot(i);
      const slab = new THREE.Box3(
        new THREE.Vector3(at.x - RACK.w / 2, at.y - RACK.h / 2, at.z - RACK.d / 2),
        new THREE.Vector3(at.x + RACK.w / 2, at.y + RACK.h / 2, at.z + RACK.d / 2),
      );
      const faces = new THREE.Box3();
      for (const k of used) {
        const p = new THREE.Vector3(position.getX(k), position.getY(k), position.getZ(k)).applyMatrix4(mesh.matrixWorld);
        if (slab.containsPoint(p)) faces.expandByPoint(p);
      }
      expect(faces.max.y, `slab ${i} top`).toBeCloseTo(slab.max.y, 5);
      expect(faces.max.z, `slab ${i} front`).toBeCloseTo(slab.max.z, 5);
    });
    const placed = used.filter((k) => [0, 1, 2].some((i) => {
      const at = rackSpot(i);
      return Math.abs(position.getX(k) - at.x) <= RACK.w / 2 + 1e-6 && Math.abs(position.getY(k) - at.y) <= RACK.h / 2 + 1e-6 && Math.abs(position.getZ(k) - at.z) <= RACK.d / 2 + 1e-6;
    }));
    expect(placed).toHaveLength(used.length);
    const sides = meshes(scene).find((m) => !m.material.map && usedNormals(m).size === 4);
    expect(usedNormals(sides)).toEqual(new Set(['1,0,0', '-1,0,0', '0,-1,0', '0,0,-1']));
  });

  it('keeps the shared side material when it rebuilds', () => {
    const scene = new THREE.Scene();
    const rack = createRack(scene);
    rack.show(lanes(2));
    const sides = meshes(scene).find((m) => !m.material.map && usedNormals(m).size === 4).material;
    const disposed = vi.fn();
    sides.addEventListener('dispose', disposed);
    rack.show(lanes(5));
    expect(disposed).not.toHaveBeenCalled();
    expect(meshes(scene).find((m) => !m.material.map && usedNormals(m).size === 4).material).toBe(sides);
  });
});
