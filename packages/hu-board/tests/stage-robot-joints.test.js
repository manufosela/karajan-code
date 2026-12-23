import { describe, expect, it } from 'vitest';
import * as THREE from '../public/stage/three-stage.min.js';
import { bellows, buildArm } from '../public/stage/robot-joints.js';

describe('bellows geometry', () => {
  it('spans the requested heights and radii with the requested ridges and triangles', () => {
    const options = { inner: 0.12, outer: 0.2, bottom: -0.5, top: 0.5, folds: 4, segments: 12 };
    const geometry = bellows(options);
    const positions = geometry.getAttribute('position');
    const heights = [];
    const radii = [];
    const ridgeHeights = new Set();
    for (let i = 0; i < positions.count; i += 1) {
      const height = positions.getY(i);
      const radius = Math.hypot(positions.getX(i), positions.getZ(i));
      heights.push(height);
      radii.push(radius);
      if (Math.abs(radius - options.outer) < 1e-6) ridgeHeights.add(height);
    }
    expect(Math.min(...heights)).toBeCloseTo(options.bottom);
    expect(Math.max(...heights)).toBeCloseTo(options.top);
    expect(Math.min(...radii)).toBeCloseTo(options.inner);
    expect(Math.max(...radii)).toBeCloseTo(options.outer);
    expect(radii.every((radius) => radius >= options.inner - 1e-6 && radius <= options.outer + 1e-6)).toBe(true);
    expect(ridgeHeights.size).toBe(options.folds);
    expect(geometry.index.count / 3).toBe(options.folds * 2 * options.segments * 2);
  });
});

describe('the reusable mechanical arm', () => {
  it('places each shoulder and hand and uses all five supplied materials', () => {
    const materials = Object.fromEntries(['shell', 'trim', 'finger', 'joint', 'rubber'].map((role) => [role, new THREE.MeshStandardMaterial()]));
    for (const side of [-1, 1]) {
      const arm = buildArm(side, { x: 0.8, y: 1.12 }, materials);
      expect(arm.pivot.position.x).toBeCloseTo(side * 0.8);
      expect(arm.pivot.position.y).toBeCloseTo(1.12);
      arm.pivot.updateMatrixWorld(true);
      const shoulder = arm.pivot.getWorldPosition(new THREE.Vector3());
      const hand = arm.hand.getWorldPosition(new THREE.Vector3());
      expect(hand.y - shoulder.y).toBeCloseTo(-0.9);
      const used = new Set();
      arm.pivot.traverse((object) => { if (object.isMesh) used.add(object.material); });
      expect(used).toEqual(new Set(Object.values(materials)));
      expect(arm.swing.isObject3D).toBe(true);
    }
  });

  it('has three fingers with rubber tips and rubber between rigid arm parts', () => {
    const materials = Object.fromEntries(['shell', 'trim', 'finger', 'joint', 'rubber'].map((role) => [role, new THREE.MeshStandardMaterial()]));
    const arm = buildArm(1, { x: 0.8, y: 1.12 }, materials);
    const fingers = [];
    const tips = [];
    const elbow = [];
    arm.hand.traverse((object) => {
      if (object.isMesh && object.material === materials.finger) fingers.push(object);
      if (object.isMesh && object.material === materials.rubber) tips.push(object);
    });
    arm.swing.traverse((object) => {
      if (object.isMesh && object.material === materials.rubber && !tips.includes(object)) elbow.push(object);
    });
    expect(fingers).toHaveLength(3);
    expect(tips).toHaveLength(3);
    expect(elbow.length).toBeGreaterThan(0);
  });
});
