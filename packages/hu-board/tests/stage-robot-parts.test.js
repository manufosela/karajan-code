// KJC-TSK-1938 (ADR 0081 phase 2, ADR 0082): the pilot robot is rebuilt in Blender from the film's own
// geometry, so it looks the same. robotParts takes a robot built by the cast and lists what bpy needs:
// the bones (one per part the stage moves), every mesh's triangles in the robot's frame with the bone
// that carries it, and each material's look. The baton and the contact shadow stay out: the stage swaps
// what the hand holds and keeps the shadow disc as it is.
import { describe, expect, it } from 'vitest';

import { createKarajanRobot } from '../assets/robot/karajan-robot.mjs';
import { robotParts } from '../scripts/robot-parts.mjs';
// The same module the stage's bare `three` resolves to (vitest.config.js aliases it).
import * as THREE from '../public/stage/three-stage.min.js';

const look = { accent: 0x34e07f, bow: 0xeef1f6, name: 'Karajan Code' };
// No dots in bone names: three's GLTFLoader strips them (PropertyBinding.sanitizeNodeName).
const BONES = ['hover', 'head', 'eyes', 'armL', 'armLSwing', 'armLHand', 'armR', 'armRSwing', 'armRHand'];

const trianglesOf = (mesh) => (mesh.geometry.index ? mesh.geometry.index.count : mesh.geometry.attributes.position.count) / 3;

describe('robotParts', () => {
  it('names one bone per part the stage moves, each under its parent, at its rest place', () => {
    const { bones } = robotParts(createKarajanRobot(look));
    expect(bones.map((b) => b.name)).toEqual(BONES);
    const byName = Object.fromEntries(bones.map((b) => [b.name, b]));
    expect(byName.hover).toMatchObject({ parent: null, position: [0, 0.1, 0] });
    expect(byName.head).toMatchObject({ parent: 'hover', position: [0, 2.4, 0] });
    expect(byName.eyes.parent).toBe('head');
    expect(Math.abs(byName.eyes.position[2] - 0.935)).toBeLessThanOrEqual(0.02);
    expect(byName.armL).toMatchObject({ parent: 'hover', position: [-0.8, 1.12, 0] });
    expect(byName.armLSwing).toMatchObject({ parent: 'armL', position: [0, 0, 0] });
    expect(byName.armRHand).toMatchObject({ parent: 'armRSwing', position: [0, -0.9, 0] });
  });

  it('keeps every triangle of the robot but the baton and the contact shadow', () => {
    const robot = createKarajanRobot(look);
    const baton = new Set();
    robot.armR.hand.children.forEach((held) => held.traverse((o) => baton.add(o)));
    let expected = 0;
    robot.hover.traverse((o) => { if (o.isMesh && !baton.has(o)) expected += trianglesOf(o); });
    const { parts } = robotParts(robot);
    expect(parts.reduce((n, p) => n + p.index.length / 3, 0)).toBe(expected);
  });

  it('uses at most 9500 triangles for the robot', () => {
    const { parts } = robotParts(createKarajanRobot(look));
    expect(parts.reduce((sum, part) => sum + part.index.length / 3, 0)).toBeLessThanOrEqual(9500);
  });

  it('gives each part the bone that carries it', () => {
    const { parts } = robotParts(createKarajanRobot(look));
    const bonesOf = (material) => new Set(parts.filter((p) => p.material === material).map((p) => p.bone));
    expect(bonesOf('glow')).toEqual(new Set(['eyes', 'head', 'hover']));
    expect(bonesOf('accent')).toEqual(new Set(['hover']));
    expect(bonesOf('bow')).toEqual(new Set(['hover']));
    expect(bonesOf('frame')).toEqual(new Set(['head', 'hover', 'armLSwing', 'armRSwing']));
    expect(bonesOf('white')).toEqual(new Set(['hover', 'head', 'armLSwing', 'armRSwing']));
    expect(bonesOf('grey')).toEqual(new Set(['hover', 'head', 'armLSwing', 'armRSwing', 'armLHand', 'armRHand']));
    expect(bonesOf('rubber')).toEqual(new Set(['hover', 'armLSwing', 'armRSwing']));
    expect(bonesOf('visor')).toEqual(new Set(['head']));
  });

  it('keeps every part above the floor at rest', () => {
    const { parts } = robotParts(createKarajanRobot(look));
    const heights = parts.flatMap((part) => part.positions.filter((_, i) => i % 3 === 1));
    expect(Math.min(...heights)).toBeGreaterThan(0);
  });

  it('keeps the hover body inside the coats between heights 0.3 and 1.2', () => {
    const { parts } = robotParts(createKarajanRobot(look));
    const radii = [];
    for (const part of parts.filter((p) => p.bone === 'hover' && p.material !== 'bow')) {
      for (let i = 0; i < part.positions.length; i += 3) {
        const [x, y, z] = part.positions.slice(i, i + 3);
        if (y - 0.1 >= 0.3 && y - 0.1 <= 1.2) radii.push(Math.hypot(x, z));
      }
    }
    expect(radii.length).toBeGreaterThan(0);
    expect(Math.max(...radii)).toBeLessThanOrEqual(0.865);
  });

  it("places every vertex in the robot's frame, where the cast draws it", () => {
    const robot = createKarajanRobot(look);
    robot.armR.hand.clear(); // the baton stays out
    robot.root.updateMatrixWorld(true);
    const drawn = new THREE.Box3().setFromObject(robot.hover);
    const { parts } = robotParts(createKarajanRobot(look));
    const listed = new THREE.Box3();
    for (const p of parts) for (let i = 0; i < p.positions.length; i += 3) listed.expandByPoint(new THREE.Vector3(...p.positions.slice(i, i + 3)));
    for (const axis of ['x', 'y', 'z']) {
      expect(listed.min[axis]).toBeCloseTo(drawn.min[axis], 4);
      expect(listed.max[axis]).toBeCloseTo(drawn.max[axis], 4);
    }
    for (const p of parts) expect(p.normals).toHaveLength(p.positions.length);
  });

  it("describes each material's look by its role", () => {
    const { materials } = robotParts(createKarajanRobot(look));
    expect(Object.keys(materials).toSorted()).toEqual(['accent', 'bow', 'frame', 'glow', 'grey', 'rubber', 'visor', 'white']);
    expect(materials.white).toMatchObject({ color: 0xe6eaf0, roughness: 0.3, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.15 });
    expect(materials.visor).toMatchObject({ color: 0x173247, roughness: 0.08, clearcoatRoughness: 0.04 });
    expect(materials.glow).toMatchObject({ color: look.accent, emissive: look.accent, emissiveIntensity: 2.4 });
    expect(materials.accent).toMatchObject({ color: look.accent, emissive: look.accent, emissiveIntensity: 0.12, roughness: 0.4 });
    expect(materials.bow.color).toBe(look.bow);
    expect(materials.grey.metalness).toBe(0.75);
    expect(materials.rubber.roughness).toBe(0.85);
  });
});
