// KJC-TSK-1976 (ADR 0081): the atril (cast/stand.js, a checked copy that is never edited) is merged from
// outside, by stand-merge.js: what never moves (its legs, pole, desk board and lip, and the visor) as one mesh
// coloured by role, each arm as one, its two eyes as one. The sheets and the name plate (textured) stay.
// 18 meshes become 9, and every pose of live() and turnTo() draws the same triangles in the same place.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as THREE from '../public/stage/three-stage.min.js';

// The sheets and the plate paint on a canvas: a stand-in that only takes the calls.
globalThis.document ??= {
  createElement: () => ({ width: 0, height: 0, getContext: () => new Proxy({}, { get: (t, k) => t[k] ?? (() => {}), set: () => true }) }),
};
const { createStand } = await import('../public/stage/cast/stand.js');
const { mergeStand } = await import('../public/stage/stand-merge.js');

const PAGES = [['atril', 'skills'], ['TDD', 'skill'], ['Sonar', 'skill']];
const build = (merged) => {
  const stand = createStand('atril', PAGES);
  if (merged) mergeStand(stand);
  return stand;
};
const meshesOf = (root, visibleOnly = false) => {
  const out = [];
  root[visibleOnly ? 'traverseVisible' : 'traverse']((o) => { if (o.isMesh) out.push(o); });
  return out;
};
/** The count, mean and mean square of every visible triangle corner in world space: what the stand draws, and where. */
function drawn(root) {
  root.updateMatrixWorld(true);
  const v = new THREE.Vector3();
  const sum = [0, 0, 0];
  const squares = [0, 0, 0];
  let count = 0;
  for (const mesh of meshesOf(root, true)) {
    const { position } = mesh.geometry.attributes;
    const { index } = mesh.geometry;
    const corners = index ? index.count : position.count;
    for (let i = 0; i < corners; i++) {
      v.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(mesh.matrixWorld);
      v.toArray().forEach((x, axis) => { sum[axis] += x; squares[axis] += x * x; });
      count++;
    }
  }
  return { count, mean: sum.map((s) => s / count), square: squares.map((s) => s / count) };
}
const POSES = {
  'at rest': () => {},
  'blinking, looking right and cheering': (stand) => stand.live(0.5, 1, 0.8),
  'turning a page halfway': (stand) => { stand.live(0, -1, 0); stand.turnTo(1, 0.5); },
  'on the third sheet': (stand) => stand.turnTo(2, 1),
};

describe('the atril merged by role', () => {
  it('draws 9 meshes instead of 18', () => {
    expect(meshesOf(build(false).group)).toHaveLength(18);
    expect(meshesOf(build(true).group)).toHaveLength(9);
  });

  it('keeps the five textured meshes (the plate and the sheets) as they were', () => {
    const textured = (stand) => meshesOf(stand.group).filter((m) => m.material.map);
    expect(textured(build(true))).toHaveLength(5);
    expect(textured(build(true)).every((m) => !m.geometry.attributes.role)).toBe(true);
  });

  it('colours the four merged meshes by role: the fixed parts, each arm and the eyes', () => {
    const merged = meshesOf(build(true).group).filter((m) => m.geometry.attributes.role);
    expect(merged).toHaveLength(4);
  });

  it.each(Object.keys(POSES))('draws the same triangles in the same place %s', (pose) => {
    const before = build(false);
    const after = build(true);
    POSES[pose](before);
    POSES[pose](after);
    const [a, b] = [drawn(before.group), drawn(after.group)];
    expect(b.count).toBe(a.count);
    for (let axis = 0; axis < 3; axis++) {
      expect(b.mean[axis]).toBeCloseTo(a.mean[axis], 5);
      expect(b.square[axis]).toBeCloseTo(a.square[axis], 5);
    }
  });

  it('is what the crew stands on the floor', () => {
    const crew = readFileSync(new URL('../public/stage/crew.js', import.meta.url), 'utf8');
    expect(crew).toMatch(/import \{ mergeStand \} from '\.\/stand-merge\.js';/);
    expect(crew).toMatch(/mergeStand\(stand\)/);
  });
});
