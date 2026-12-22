// KJC-TSK-1935 (ADR 0081 phase 1): what the merge must leave alone. The shared side material of the
// warehouse is never disposed, not even when the shelf empties; the release table's pile notes are
// never merged into the wooden mesh, so each card keeps its own note.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RACK } from '../public/stage/warehouse.js';
import { createRack } from '../public/stage/warehouse-rack.js';
import { createReleaseTable } from '../public/stage/release-table.js';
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
const sidesOf = (scene) => meshes(scene).find((mesh) => {
  if (mesh.material.map) return false;
  const normals = mesh.geometry.attributes.normal;
  return new Set(Array.from(mesh.geometry.index.array, (i) => `${normals.getX(i)},${normals.getY(i)},${normals.getZ(i)}`)).size === 4;
});
const lanes = (filled) => Array.from({ length: RACK.high * RACK.deep }, (_, i) => (i < filled ? `HU-${100 + i}` : null));

describe('the warehouse side material', () => {
  it('is never disposed, not even when the shelf empties', () => {
    const scene = new THREE.Scene();
    const rack = createRack(scene);
    rack.show(lanes(2));
    const sides = sidesOf(scene).material;
    const disposed = vi.fn();
    sides.addEventListener('dispose', disposed);
    rack.show(lanes(0));
    expect(disposed).not.toHaveBeenCalled();
    expect(meshes(scene)).toHaveLength(1);
  });
});

describe('the release table pile', () => {
  // KJC-TSK-1948: the notes are one mesh on the label atlas, four corners per card note.
  it('keeps the card notes in one mesh and the sign plate with its own material', () => {
    const parent = new THREE.Group();
    const table = createReleaseTable(parent);
    table.show([{ id: 'KJC-TSK-0001' }, { id: 'KJC-TSK-0002' }, { id: 'KJC-TSK-0003' }], null);
    const notes = table.group.children.find((o) => o.isGroup && o.children.length === 1);
    expect(notes).toBeDefined();
    expect(notes.children.every((m) => m.isMesh)).toBe(true);
    expect(notes.children[0].geometry.attributes.position.count).toBe(3 * 4);
    const plate = table.group.children.find((o) => o.isMesh && o.material.type === 'MeshBasicMaterial' && o.material.map);
    expect(plate).toBeDefined();
    expect(plate.material.color.getHex()).toBe(0xffffff);
  });
});
