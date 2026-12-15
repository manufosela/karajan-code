// KJC-TSK-1948 (ADR 0081 phase 2), step 3: the release table's pile of card notes is one mesh on the
// label atlas (label-atlas.js): every note flat on the table, one above the other, the newest on top,
// each with its own cell; a new pile frees the old mesh, material and texture.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createReleaseTable } from '../public/stage/release-table.js';
import { noteLines } from '../public/stage/wall-drone.js';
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

const cards = (n) => Array.from({ length: n }, (_, i) => ({ id: `KJC-TSK-${String(i + 1).padStart(4, '0')}` }));
const noteMeshes = (table) => {
  const found = [];
  table.group.traverse((o) => { if (o.isMesh && o.material.map && o.material.type === 'MeshBasicMaterial' && o.geometry.attributes.position.count % 4 === 0 && o.parent !== table.group) found.push(o); });
  return found;
};

describe('the pile of release notes in one mesh', () => {
  it('is one mesh with one texture, every card number painted once, oldest first', () => {
    const table = createReleaseTable(new THREE.Group());
    painted = [];
    table.show(cards(3), null);
    const notes = noteMeshes(table);
    expect(notes).toHaveLength(1);
    const numbers = cards(3).map((c) => noteLines(c.id)[1]);
    expect(painted.filter((t) => numbers.includes(t))).toEqual(numbers.toReversed());
  });

  it('lays every note flat, one above the other, the newest on top in the last cell', () => {
    const table = createReleaseTable(new THREE.Group());
    table.show(cards(3), null);
    const [mesh] = noteMeshes(table);
    const position = mesh.geometry.attributes.position;
    const uv = mesh.geometry.attributes.uv;
    const notes = [0, 1, 2].map((n) => {
      const ys = [0, 1, 2, 3].map((k) => position.getY(n * 4 + k));
      const us = [0, 1, 2, 3].map((k) => uv.getX(n * 4 + k));
      const vs = [0, 1, 2, 3].map((k) => uv.getY(n * 4 + k));
      return { y: ys[0], flat: Math.max(...ys) - Math.min(...ys), u: (Math.min(...us) + Math.max(...us)) / 2, v: (Math.min(...vs) + Math.max(...vs)) / 2 };
    });
    for (const note of notes) expect(note.flat).toBeCloseTo(0, 6);
    const byHeight = notes.toSorted((a, b) => a.y - b.y);
    expect(byHeight[0].y).toBeLessThan(byHeight[1].y);
    expect(byHeight[1].y).toBeLessThan(byHeight[2].y);
    // Three notes: a 2 x 2 atlas; the third label (the newest card) sits in the lower-left cell.
    expect(byHeight[2].u).toBeLessThan(0.5);
    expect(byHeight[2].v).toBeLessThan(0.5);
    expect(new Set(notes.map((n) => `${n.u < 0.5}${n.v < 0.5}`)).size).toBe(3);
  });

  it('frees the old pile when the cards change, and keeps no mesh for no cards', () => {
    const table = createReleaseTable(new THREE.Group());
    table.show(cards(2), null);
    const [old] = noteMeshes(table);
    const freed = new Set();
    for (const thing of [old.geometry, old.material, old.material.map]) thing.addEventListener('dispose', () => freed.add(thing));
    table.show(cards(4), null);
    expect(freed).toEqual(new Set([old.geometry, old.material, old.material.map]));
    expect(noteMeshes(table)).toHaveLength(1);
    table.show([], null);
    expect(noteMeshes(table)).toHaveLength(0);
  });
});
