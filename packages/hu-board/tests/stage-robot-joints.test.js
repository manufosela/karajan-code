import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from '../public/stage/three-stage.min.js';
import { bellows, bolt, box, buildArm } from '../public/stage/robot-joints.js';
import { createAgentFigure } from '../public/stage/agent-figure.js';
import { typeOn } from '../public/stage/agents-floor.js';

describe('bolt', () => {
  it('builds a hexagonal steel head with the supplied material and transform', () => {
    const material = new THREE.MeshStandardMaterial();
    const head = bolt(material, [1, 2, 3], [0.2, 0.3, 0.4]);
    expect(head.isMesh).toBe(true);
    expect(head.material).toBe(material);
    expect(head.position.toArray()).toEqual([1, 2, 3]);
    expect(head.rotation.toArray().slice(0, 3)).toEqual([0.2, 0.3, 0.4]);
    expect(head.geometry.parameters).toMatchObject({ radiusTop: 0.035, radiusBottom: 0.035, height: 0.03, radialSegments: 6 });
  });
});

describe('box', () => {
  it('builds a rounded box with the requested dimensions', () => {
    const geometry = box(1.8, 1.16, 0.3, 3, 0.14);
    geometry.computeBoundingBox();
    const size = geometry.boundingBox.getSize(new THREE.Vector3());
    expect(size.x).toBeCloseTo(1.8);
    expect(size.y).toBeCloseTo(1.16);
    expect(size.z).toBeCloseTo(0.3);
  });
});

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
    const rubber = [];
    arm.swing.traverse((object) => {
      if (object.isMesh && object.material === materials.finger) fingers.push(object);
      if (object.isMesh && object.material === materials.rubber) rubber.push(object);
    });
    arm.pivot.updateMatrixWorld(true);
    const handPosition = arm.hand.getWorldPosition(new THREE.Vector3());
    const distance = (object) => object.getWorldPosition(new THREE.Vector3()).distanceTo(handPosition);
    expect(arm.hand.isMesh).toBe(true);
    expect(arm.hand.material).toBe(materials.joint);
    expect(arm.hand.children).toHaveLength(0);
    expect(fingers).toHaveLength(3);
    expect(rubber.filter((object) => distance(object) < 0.3)).toHaveLength(3);
    expect(rubber.filter((object) => distance(object) >= 0.3).length).toBeGreaterThan(0);
  });
});


describe('typing with a held prop', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('hides the prop while keeping every original figure mesh visible', () => {
    const context = () => new Proxy({}, { get: (target, key) => target[key] ?? (() => ({ width: 10, addColorStop() {} })) });
    vi.stubGlobal('document', { createElement: () => ({ getContext: context }) });
    const robot = createAgentFigure({ color: 0xd97757, name: 'agent' });
    const meshes = [];
    robot.root.traverse((object) => { if (object.isMesh) meshes.push(object); });
    const prop = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    robot.armR.hand.add(prop);
    const visibleThroughRoot = (object) => {
      for (let node = object; node; node = node.parent) {
        if (!node.visible) return false;
        if (node === robot.root) return true;
      }
      return false;
    };
    typeOn(robot, { typing: true, elapsed: 0, yaw: 0, accent: 0xd97757 });
    expect(prop.visible).toBe(false);
    expect(meshes.every(visibleThroughRoot)).toBe(true);
    expect(visibleThroughRoot(robot.armR.hand)).toBe(visibleThroughRoot(robot.armL.hand));
    typeOn(robot, { typing: false, elapsed: 0, yaw: 0, accent: 0xd97757 });
    expect(visibleThroughRoot(prop)).toBe(true);
  });
});
