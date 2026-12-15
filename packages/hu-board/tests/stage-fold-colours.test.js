// KJC-TSK-1951 (ADR 0081 phase 2): meshes whose materials differ only in colour draw as one mesh with
// vertex colours; the costumed pieces fold their clothes so, keeping the trim that setLight lights.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mergeByLook } from '../public/stage/merge-static.js';
import { PIECE_COSTUMES } from '../public/stage/piece-costumes.js';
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
const vertices = (mesh) => mesh.geometry.attributes.position.count;
const triangles = (root) => meshesOf(root).reduce((n, m) => n + (m.geometry.index ? m.geometry.index.count : vertices(m)) / 3, 0);
const box = (root) => {
  root.updateWorldMatrix(true, true);
  return new THREE.Box3().setFromObject(root, true);
};
/** How many vertices carry each colour, read from vertex colours where a mesh has them. */
const palette = (root) => {
  const counts = new Map();
  const add = (hex, n) => counts.set(hex, (counts.get(hex) ?? 0) + n);
  for (const mesh of meshesOf(root)) {
    const colours = mesh.material.vertexColors && mesh.geometry.attributes.color;
    if (!colours) { add(mesh.material.color.getHex(), vertices(mesh)); continue; }
    for (let i = 0; i < colours.count; i++) add(new THREE.Color(colours.getX(i), colours.getY(i), colours.getZ(i)).getHex(), 1);
  }
  return counts;
};
const matte = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.8, ...extra });

describe('mergeByLook', () => {
  it('folds the meshes whose materials differ only in colour into one vertex-coloured mesh, colour by colour', () => {
    const root = new THREE.Group();
    const red = new THREE.Mesh(new THREE.BoxGeometry(), matte(0xff0000));
    const blue = new THREE.Mesh(new THREE.SphereGeometry(0.5, 8, 6), matte(0x0000ff));
    blue.position.x = 3;
    root.add(red, blue);
    const before = palette(root);
    const bounds = box(root).clone();
    mergeByLook(root);
    const meshes = meshesOf(root);
    expect(meshes).toHaveLength(1);
    expect(meshes[0].material.vertexColors).toBe(true);
    expect(meshes[0].material.roughness).toBe(0.8);
    expect(palette(root)).toEqual(before);
    expect(box(root).max.x).toBeCloseTo(bounds.max.x, 4);
  });

  it('leaves alone the kept materials, and folds no textured or transparent one nor any other difference than colour', () => {
    const root = new THREE.Group();
    const trim = matte(0xd8dde3);
    const parts = [
      matte(0xff0000), matte(0x00ff00), trim, matte(0x0000ff, { roughness: 0.3 }),
      matte(0xffff00, { transparent: true, opacity: 0.5 }), matte(0x00ffff, { transparent: true, opacity: 0.5 }),
      matte(0xff00ff, { map: new THREE.Texture() }), matte(0x880000, { map: new THREE.Texture() }),
      matte(0x008800, { normalMap: new THREE.Texture() }), matte(0x000088, { depthWrite: false }),
      matte(0x888800, { alphaTest: 0.5 }), matte(0x008888, { polygonOffset: true }),
      matte(0x440000, { vertexColors: true }), matte(0x004400, { vertexColors: true }),
    ].map((material) => new THREE.Mesh(new THREE.BoxGeometry(), material));
    root.add(...parts);
    const originals = new Set(parts.map((p) => p.material));
    mergeByLook(root, [trim]);
    const materials = meshesOf(root).map((m) => m.material);
    expect(materials).toContain(trim);
    expect(materials.filter((m) => !originals.has(m))).toEqual([expect.objectContaining({ vertexColors: true })]);
    expect(materials).toHaveLength(13);
  });
});

describe('the costumed pieces', () => {
  const build = async (folded) => {
    vi.resetModules();
    if (folded) vi.doUnmock(MERGE);
    else {
      vi.doMock(MERGE, async (load) => {
        const real = await load();
        return { ...real, mergeAdditions: (anchors, fn) => real.mergeAdditions(anchors, fn) };
      });
    }
    const { createCostumedPiece } = await import('../public/stage/costumed-piece.js');
    return Object.entries(PIECE_COSTUMES).map(([id, costume]) => createCostumedPiece(id, costume));
  };

  it('draw fewer meshes, with every triangle in place and every colour where it was', async () => {
    const before = await build(false);
    const after = await build(true);
    const count = (pieces) => pieces.reduce((n, p) => n + meshesOf(p.group).length, 0);
    expect(count(after)).toBeLessThan(count(before));
    after.forEach(({ group }, i) => {
      expect(triangles(group)).toBe(triangles(before[i].group));
      expect(palette(group)).toEqual(palette(before[i].group));
      const [a, b] = [box(before[i].group), box(group)];
      for (const axis of ['x', 'y', 'z']) {
        expect(b.min[axis]).toBeCloseTo(a.min[axis], 4);
        expect(b.max[axis]).toBeCloseTo(a.max[axis], 4);
      }
    });
  });

  it('still light their trim', async () => {
    const lit = (piece) => {
      piece.setLight(1);
      return meshesOf(piece.group).filter((m) => !m.material.vertexColors && m.material.emissive?.getHex() > 0).length;
    };
    const before = await build(false);
    const after = await build(true);
    after.forEach((piece, i) => expect(lit(piece) > 0).toBe(lit(before[i]) > 0));
    expect(after.some((piece) => lit(piece) > 0)).toBe(true);
  });
});
