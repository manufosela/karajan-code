// KJC-TSK-1949 (ADR 0081 phase 2): what a build adds to each anchor (a robot's hover, head, hands) is
// merged by material on that anchor alone, so a hat still turns with the head and a coat with the body;
// what the anchor held before the build is left as it was.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mergeAdditions } from '../public/stage/merge-static.js';
import { PIECE_COSTUMES } from '../public/stage/piece-costumes.js';
import * as THREE from '../public/stage/three-stage.min.js';

const context = () => new Proxy({}, { get: (target, key) => target[key] ?? (() => ({ width: 10, addColorStop() {} })) });
beforeEach(() => vi.stubGlobal('document', { createElement: () => ({ getContext: context }) }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock('../public/stage/merge-static.js');
});

const meshesOf = (root) => {
  const found = [];
  root.traverse((o) => { if (o.isMesh) found.push(o); });
  return found;
};
const own = (anchor) => anchor.children.flatMap((c) => (c.isBone || c.name === 'head' ? [] : meshesOf(c)));
const triangles = (root) => meshesOf(root).reduce((n, m) => n + (m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count) / 3, 0);
const box = (root) => {
  root.updateWorldMatrix(true, true);
  return new THREE.Box3().setFromObject(root, true);
};

describe('mergeAdditions', () => {
  const rig = () => {
    const hover = new THREE.Group();
    const head = new THREE.Group();
    head.name = 'head';
    head.position.y = 1;
    hover.add(head);
    const kept = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    hover.add(kept);
    return { hover, head, kept };
  };

  it('merges what the build adds to each anchor on that anchor, by material, and returns its result', () => {
    const { hover, head, kept } = rig();
    const cloth = new THREE.MeshStandardMaterial();
    const felt = new THREE.MeshStandardMaterial();
    const result = mergeAdditions([hover, head], () => {
      hover.add(new THREE.Mesh(new THREE.BoxGeometry(), cloth), new THREE.Mesh(new THREE.SphereGeometry(), cloth));
      const hat = new THREE.Group();
      hat.add(new THREE.Mesh(new THREE.CylinderGeometry(), felt), new THREE.Mesh(new THREE.TorusGeometry(), felt));
      head.add(hat);
      return 'dressed';
    });
    expect(result).toBe('dressed');
    expect(hover.children).toContain(kept);
    expect(own(hover).filter((m) => m !== kept).map((m) => m.material)).toEqual([cloth]);
    expect(meshesOf(head).map((m) => m.material)).toEqual([felt]);
  });

  it('keeps the added parts turning with their anchor', () => {
    const { hover, head } = rig();
    mergeAdditions([hover, head], () => {
      const brim = new THREE.Mesh(new THREE.BoxGeometry(1, 0.1, 1), new THREE.MeshStandardMaterial());
      brim.position.set(0, 0.5, 0);
      head.add(brim, new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), brim.material));
    });
    head.rotation.z = Math.PI / 2;
    const [hat] = meshesOf(head);
    const turned = box(hat);
    expect(turned.max.y - turned.min.y).toBeCloseTo(1, 4);
  });
});

describe('the costumed pieces', () => {
  const build = async (merged) => {
    vi.resetModules();
    if (merged) vi.doUnmock('../public/stage/merge-static.js');
    else vi.doMock('../public/stage/merge-static.js', async (load) => ({ ...(await load()), mergeAdditions: (anchors, fn) => fn() }));
    const { createCostumedPiece } = await import('../public/stage/costumed-piece.js');
    return Object.entries(PIECE_COSTUMES).map(([id, costume]) => createCostumedPiece(id, costume).group);
  };

  it('draw fewer meshes, with every triangle in the same place', async () => {
    const before = await build(false);
    const after = await build(true);
    const count = (groups) => groups.reduce((n, g) => n + meshesOf(g).length, 0);
    expect(count(after)).toBeLessThan(count(before));
    after.forEach((group, i) => {
      expect(triangles(group)).toBe(triangles(before[i]));
      const [a, b] = [box(before[i]), box(group)];
      for (const axis of ['x', 'y', 'z']) {
        expect(b.min[axis]).toBeCloseTo(a.min[axis], 4);
        expect(b.max[axis]).toBeCloseTo(a.max[axis], 4);
      }
    });
  });
});
