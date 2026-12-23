// KJC-TSK-1966 (ADR 0081): the marks over a waiting host draw one mesh per material (the hourglass its sand
// and its frame, the "!" and the check one each), the same triangles in the same place; they still show,
// pulse and spin as before (wait-mark.js).
import { describe, expect, it } from 'vitest';

import { showWaitMark } from '../public/stage/wait-mark.js';
import * as THREE from '../public/stage/three-stage.min.js';

const meshesOf = (root) => {
  const found = [];
  root.traverse((o) => { if (o.isMesh) found.push(o); });
  return found;
};
const triangles = (g) => (g.index ? g.index.count : g.attributes.position.count) / 3;
const sum = (geometries) => geometries.reduce((n, g) => n + triangles(g), 0);
const marked = () => {
  const robot = { hover: new THREE.Group() };
  showWaitMark(robot, { mark: 'hourglass', spin: 0 });
  return robot;
};
/** A mark's box in its own frame, at rest. */
const restBox = (mark) => {
  const holder = new THREE.Group();
  const copy = mark.clone();
  copy.position.set(0, 0, 0);
  copy.rotation.set(0, 0, 0);
  copy.scale.setScalar(1);
  copy.visible = true;
  holder.add(copy);
  holder.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(holder, true);
};

describe('the wait marks', () => {
  it('draw one mesh per material: the hourglass two, the "!" and the check one each', () => {
    const { waitMarks } = marked();
    const count = (mark) => ({ meshes: meshesOf(mark).length, materials: new Set(meshesOf(mark).map((m) => m.material)).size });
    expect(count(waitMarks.hourglass)).toEqual({ meshes: 2, materials: 2 });
    expect(count(waitMarks.alert)).toEqual({ meshes: 1, materials: 1 });
    expect(count(waitMarks.check)).toEqual({ meshes: 1, materials: 1 });
  });

  it('keep every triangle of their parts', () => {
    const { waitMarks } = marked();
    const tris = (mark) => sum(meshesOf(mark).map((m) => m.geometry));
    expect(tris(waitMarks.hourglass)).toBe(sum([
      new THREE.ConeGeometry(0.42, 0.55, 20), new THREE.ConeGeometry(0.42, 0.55, 20),
      new THREE.CylinderGeometry(0.5, 0.5, 0.08, 20), new THREE.CylinderGeometry(0.5, 0.5, 0.08, 20),
    ]));
    expect(tris(waitMarks.alert)).toBe(sum([new THREE.CapsuleGeometry(0.16, 0.7, 6, 12), new THREE.SphereGeometry(0.18, 16, 12)]));
    expect(tris(waitMarks.check)).toBe(sum([new THREE.CapsuleGeometry(0.14, 0.45, 6, 12), new THREE.CapsuleGeometry(0.14, 0.95, 6, 12)]));
  });

  it('keep their parts in place: the hourglass between its plates, the "!" from its dot to the top of its bar', () => {
    const { waitMarks } = marked();
    const glass = restBox(waitMarks.hourglass);
    expect(glass.min.y).toBeCloseTo(-0.66, 4);
    expect(glass.max.y).toBeCloseTo(0.66, 4);
    expect(glass.max.x).toBeCloseTo(0.5, 4);
    const bang = restBox(waitMarks.alert);
    expect(bang.min.y).toBeCloseTo(-0.18, 4);
    expect(bang.max.y).toBeCloseTo(0.75 + 0.35 + 0.16, 4);
  });

  it('still show only the mark asked for, sized, pulsing and spinning as before', () => {
    const robot = marked();
    const { alert, hourglass, check } = robot.waitMarks;
    expect([alert.visible, hourglass.visible, check.visible]).toEqual([false, true, false]);
    showWaitMark(robot, { mark: 'hourglass', spin: 0.7 });
    expect(hourglass.rotation.z).toBeCloseTo(0.7);
    expect(hourglass.scale.x).toBe(2);
    showWaitMark(robot, { mark: 'alert', pulse: 1.25 });
    expect([alert.visible, hourglass.visible, check.visible]).toEqual([true, false, false]);
    expect(alert.scale.x).toBeCloseTo(2.5);
    showWaitMark(robot, { mark: 'check' });
    expect([alert.visible, hourglass.visible, check.visible]).toEqual([false, false, true]);
    expect(check.scale.x).toBe(2);
    showWaitMark(robot, null);
    expect([alert.visible, hourglass.visible, check.visible]).toEqual([false, false, false]);
  });

  it.each([
    [{ mark: 'alert', pulse: 0.5 }, null],
    [{ mark: 'alert', pulse: 1 }, 4.9],
    [{ mark: 'hourglass', spin: 0 }, 5.4],
    [{ mark: 'hourglass', spin: 0.5 }, 5.4],
    [{ mark: 'hourglass', spin: 1 }, 5.4],
    [{ mark: 'hourglass', spin: 2 }, 5.4],
    [{ mark: 'check' }, 4.9],
  ])('centres %j above the label', (look, maximum) => {
    const robot = { hover: new THREE.Group() };
    showWaitMark(robot, look);
    const mark = robot.waitMarks[look.mark];
    robot.hover.updateMatrixWorld(true);
    const bottom = new THREE.Box3().setFromObject(mark, true).min.y;
    expect(mark.visible).toBe(true);
    expect(mark.position.x).toBe(0);
    expect(bottom).toBeGreaterThanOrEqual(4.3);
    if (maximum !== null) expect(bottom).toBeLessThanOrEqual(maximum);
  });

});
