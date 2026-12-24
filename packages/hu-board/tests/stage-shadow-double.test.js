import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import * as THREE from '../public/stage/three-stage.min.js';
import { SHADOW_CELL, addShadowDouble, drawnIndex, hookShadowDouble, shadowIndex } from '../public/stage/board-only/shadow-double.js';
import { createRiggedFigure, createRiggedRobot, parseRiggedFigure, parseRiggedRobot } from '../public/stage/board-only/rigged-robot.js';

const CELL = 0.16;
const cases = [
  ['robot', 'robot.glb', parseRiggedRobot, createRiggedRobot, { accent: 0x34e07f, name: 'MARKER_robot' }, 9016, 2700],
  ['figure', 'agent-figure.glb', parseRiggedFigure, createRiggedFigure, { color: 0x34e07f, name: 'MARKER_figure' }, 6998, 1500],
];
const templates = new Map();
const bodyOf = (root) => root.getObjectByName('body');
const drawn = (g) => Array.from(g.index.array).slice(g.drawRange.start, g.drawRange.start + g.drawRange.count);
const shadow = (body) => {
  body.onBeforeShadow();
  const indices = drawn(body.geometry);
  body.onAfterShadow();
  return indices;
};
const bounds = (g, indices) => {
  const box = new THREE.Box3();
  const point = new THREE.Vector3();
  for (const i of indices) box.expandByPoint(point.fromBufferAttribute(g.attributes.position, i));
  return box;
};
const bones = (g, indices) => {
  const result = new Map();
  const p = g.attributes.position;
  const skin = g.attributes.skinIndex;
  for (const i of indices) {
    const bone = skin.getX(i);
    if (!result.has(bone)) result.set(bone, new THREE.Box3());
    result.get(bone).expandByPoint(new THREE.Vector3().fromBufferAttribute(p, i));
  }
  return result;
};
const context = () => new Proxy({}, { get: (target, key) => target[key] ?? (() => ({ width: 10, addColorStop() {} })) });
beforeEach(() => vi.stubGlobal('document', { createElement: () => ({ getContext: context }) }));
afterEach(() => vi.unstubAllGlobals());
beforeAll(async () => {
  for (const [name, file, parse] of cases) {
    const bytes = readFileSync(new URL(`../public/stage/board-only/${file}`, import.meta.url));
    templates.set(name, await parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)));
  }
});

describe('shadowIndex', () => {
  it('uses the specified default cell size', () => {
    expect(SHADOW_CELL).toBe(0.16);
  });

  it('reads only the indices in the current draw range', () => {
    const g = new THREE.BufferGeometry();
    g.setIndex([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    g.setDrawRange(3, 3);
    expect(Array.from(drawnIndex(g))).toEqual([3, 4, 5]);
  });

  it('appends a double of the drawn body and replaces the previous double on rebuilding', () => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 4));
    g.setIndex([0, 1, 2]);
    addShadowDouble(g);
    expect(Array.from(drawnIndex(g))).toEqual([0, 1, 2]);
    expect(Array.from(g.index.array)).toEqual([0, 1, 2, 0, 1, 2]);
    addShadowDouble(g);
    expect(Array.from(drawnIndex(g))).toEqual([0, 1, 2]);
    expect(Array.from(g.index.array)).toEqual([0, 1, 2, 0, 1, 2]);
  });

  it('hooks a mesh to draw its double only during the shadow pass', () => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 4));
    g.setIndex([0, 1, 2]);
    addShadowDouble(g);
    const mesh = new THREE.Mesh(g);
    hookShadowDouble(mesh);
    expect(g.drawRange).toEqual({ start: 0, count: 3 });
    mesh.onBeforeShadow();
    expect(g.drawRange).toEqual({ start: 3, count: 3 });
    mesh.onAfterShadow();
    expect(g.drawRange).toEqual({ start: 0, count: 3 });
  });

  it('welds only vertices of the same bone and cell, keeps winding, and removes degenerate and duplicate faces without mutation', () => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([
      0.01, 0.01, 0.01, 0.02, 0.01, 0.01, 1, 0, 0, 0, 1, 0,
      0.03, 0.01, 0.01, 0.04, 0.01, 0.01,
    ], 3));
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute([
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      1, 0, 0, 0, 1, 0, 0, 0,
    ], 4));
    g.setIndex([0, 2, 3, 1, 2, 3, 0, 1, 2, 4, 2, 3, 5, 2, 3]);
    const before = g.toJSON();
    const result = Array.from(shadowIndex(g, CELL));
    expect(result.length).toBe(6);
    expect(result.length % 3).toBe(0);
    expect(result.every((i) => Number.isInteger(i) && i >= 0 && i < 6)).toBe(true);
    const triangles = [result.slice(0, 3), result.slice(3, 6)];
    expect(triangles.every((t) => t[(t.indexOf(2) + 1) % 3] === 3)).toBe(true);
    expect(new Set(triangles.map((t) => g.attributes.skinIndex.getX(t.find((i) => i !== 2 && i !== 3))))).toEqual(new Set([0, 1]));
    expect(triangles.every((t) => new Set(t).size === 3)).toBe(true);
    expect(g.toJSON()).toEqual(before);
  });

  it('deduplicates cyclic rotations without discarding the opposite winding', () => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Array(12).fill(0), 4));
    g.setIndex([0, 1, 2, 1, 2, 0, 0, 2, 1]);
    const result = Array.from(shadowIndex(g, CELL));
    const faces = [];
    for (let i = 0; i < result.length; i += 3) {
      const face = result.slice(i, i + 3);
      const start = face.indexOf(0);
      faces.push([...face.slice(start), ...face.slice(0, start)]);
    }
    expect(faces).toHaveLength(2);
    expect(faces).toContainEqual([0, 1, 2]);
    expect(faces).toContainEqual([0, 2, 1]);
  });

  it.each(cases)('%s keeps its extent and significant bones within the triangle budget', (name, file, parse, create, look, whole, limit) => {
    const g = bodyOf(templates.get(name)).geometry;
    const source = drawn(g);
    const indices = Array.from(shadowIndex(g, CELL));
    expect(source.length / 3).toBe(whole);
    expect(indices.length / 3).toBeLessThanOrEqual(limit);
    expect(indices.length % 3).toBe(0);
    const original = bounds(g, source);
    const reduced = bounds(g, indices);
    for (const side of ['min', 'max']) for (const axis of ['x', 'y', 'z']) {
      expect(Math.abs(original[side][axis] - reduced[side][axis])).toBeLessThanOrEqual(CELL + 1e-6);
    }
    const originalBones = bones(g, source);
    const reducedBones = bones(g, indices);
    for (const [bone, box] of originalBones) {
      const size = box.getSize(new THREE.Vector3());
      if (Math.min(size.x, size.y, size.z) > CELL) expect(reducedBones.has(bone), `bone ${bone}`).toBe(true);
    }
  });
});

describe('shadow draws', () => {
  it('keeps both windings of an absorbed double-sided plane in the shadow', () => {
    const actor = createRiggedRobot(templates.get('robot'), { accent: 0x34e07f, name: 'MARKER_plane' });
    const body = bodyOf(actor.root);
    const firstClothVertex = body.geometry.attributes.position.count;
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshStandardMaterial({ side: THREE.DoubleSide }));
    plane.position.set(10, 10, 10);
    actor.absorb(() => actor.head.add(plane));
    const indices = shadow(body);
    const positions = body.geometry.attributes.position;
    const faces = [];
    for (let i = 0; i < indices.length; i += 3) {
      const triangle = indices.slice(i, i + 3);
      if (triangle.every((vertex) => vertex >= firstClothVertex)) {
        const points = triangle.map((vertex) => new THREE.Vector3().fromBufferAttribute(positions, vertex));
        const normal = new THREE.Vector3().crossVectors(points[1].clone().sub(points[0]), points[2].clone().sub(points[0]));
        if (Math.abs(normal.length() - 4) < 1e-4) faces.push(normal);
      }
    }
    expect(faces).toHaveLength(4);
    const forward = faces.filter((normal) => normal.dot(faces[0]) > 0);
    const reverse = faces.filter((normal) => normal.dot(faces[0]) < 0);
    expect(forward).toHaveLength(2);
    expect(reverse).toHaveLength(forward.length);
  });

  it.each(cases)('%s isolates the shadow draw and restores the body without disturbing a shared template', (name, file, parse, create, look, whole, limit) => {
    const a = bodyOf(create(templates.get(name), look).root);
    const b = bodyOf(create(templates.get(name), look).root);
    const original = drawn(a.geometry);
    expect(original.length).toBe(whole * 3);
    a.onBeforeShadow();
    const double = drawn(a.geometry);
    expect(double.length).toBeGreaterThan(0);
    expect(double.length).toBeLessThanOrEqual(limit * 3);
    a.onAfterShadow();
    expect(drawn(a.geometry)).toEqual(original);
    expect(drawn(b.geometry)).toEqual(original);
    b.onBeforeShadow();
    expect(drawn(b.geometry)).toEqual(double);
    b.onAfterShadow();
    expect(drawn(b.geometry)).toEqual(original);
  });

  it.each(cases)('%s rebuilds its double after absorbing clothes twice', (name, file, parse, create, look) => {
    const actor = create(templates.get(name), look);
    const body = bodyOf(actor.root);
    const initial = drawn(body.geometry);
    const initialVertices = body.geometry.attributes.position.count;
    const cloth = () => new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.7, 0.7), new THREE.MeshStandardMaterial());
    const first = cloth();
    actor.absorb(() => actor.head.add(first));
    const once = drawn(body.geometry);
    expect(once.length).toBeGreaterThan(initial.length);
    expect(once.slice(0, initial.length)).toEqual(initial);
    const onceDouble = shadow(body);
    expect(onceDouble.some((i) => i >= initialVertices)).toBe(true);
    const second = cloth();
    const oldVertices = body.geometry.attributes.position.count;
    actor.absorb(() => actor.head.add(second));
    const twice = drawn(body.geometry);
    expect(twice.length).toBe(once.length + second.geometry.index.count);
    expect(twice.slice(0, once.length)).toEqual(once);
    const twiceDouble = shadow(body);
    expect(twiceDouble.some((i) => i >= oldVertices)).toBe(true);
    expect(body.geometry.index.count).toBe(twice.length + twiceDouble.length);
    expect(drawn(body.geometry)).toEqual(twice);
  });
});
