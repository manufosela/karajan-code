// KJC-TSK-1938 (ADR 0081 phase 2, ADR 0082): the pilot robot from the glb takes the place of the cast's
// robot behind a switch (?rig=1), on the board only. It answers to the same handles the stage already
// uses (root, hover, head, eyes, each arm's pivot, swing and hand, setGlow, setBlink, pose), so the stage
// poses it as it poses the cast's robot, and it draws in about a third of the calls.
import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

import { createRobot } from '../public/stage/cast/robot.js';
import { createKarajanRobot } from '../assets/robot/karajan-robot.mjs';
import { createRiggedRobot, parseRiggedRobot } from '../public/stage/board-only/rigged-robot.js';
import { makeRobot, useRobotMaker } from '../public/stage/robot-maker.js';
// The same module the stage's bare `three` resolves to (vitest.config.js aliases it).
import * as THREE from '../public/stage/three-stage.min.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const conductor = { accent: 0x34e07f, bow: 0xeef1f6, name: 'Karajan Code' };
const rag = { accent: 0xf0b429, name: 'kaRAGan' };

// Node has no canvas: the contact shadow paints on a context that accepts anything.
const context = () => new Proxy({}, { get: (target, key) => target[key] ?? (() => ({ addColorStop() {} })) });
beforeEach(() => vi.stubGlobal('document', { createElement: () => ({ getContext: context }) }));
afterEach(() => vi.unstubAllGlobals());

const glb = () => {
  const bytes = readFileSync(new URL('../public/stage/board-only/robot.glb', import.meta.url));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
};
/** The glb with one name in its JSON chunk renamed to another of the same length (the chunk keeps its size). */
const renamed = (from, to) => {
  const bytes = new Uint8Array(glb());
  const text = new TextDecoder('latin1').decode(bytes);
  for (let at = text.indexOf(`"${from}"`); at >= 0; at = text.indexOf(`"${from}"`, at + 1)) {
    bytes.set(new TextEncoder().encode(`"${to}"`), at);
  }
  return bytes.buffer;
};

let template;
beforeAll(async () => {
  template = await parseRiggedRobot(glb());
});

describe('a rigged robot that cannot be posed is refused when it loads, not when the factory builds', () => {
  it('without a bone the stage moves', async () => {
    await expect(parseRiggedRobot(renamed('armRHand', 'armRPaws'))).rejects.toThrow(/armRHand/);
  });

  it('without a material the stage colours', async () => {
    await expect(parseRiggedRobot(renamed('accent', 'accen_'))).rejects.toThrow(/accent/);
  });
});

const meshes = (root) => {
  const all = [];
  root.traverse((o) => { if (o.isMesh) all.push(o); });
  return all;
};
const world = (object) => {
  object.updateWorldMatrix(true, true);
  return object.getWorldPosition(new THREE.Vector3());
};
const apart = (a, b) => world(a).distanceTo(world(b));

// Read actual mesh vertices, including its transform, in the requested object's frame.
const batonVertices = (robot, frame) => {
  const baton = meshes(robot.armR.hand)[0];
  robot.root.updateWorldMatrix(true, true);
  const transform = frame.matrixWorld.clone().invert().multiply(baton.matrixWorld);
  const positions = baton.geometry.attributes.position;
  return Array.from({ length: positions.count }, (_, i) =>
    new THREE.Vector3().fromBufferAttribute(positions, i).applyMatrix4(transform));
};
const ends = (vertices, hand) => vertices.toSorted((a, b) => a.distanceTo(hand) - b.distanceTo(hand));

describe('the rigged robot', () => {
  it('holds its baton by the thick end, pointing forward and slightly up at rest', () => {
    const robot = createRiggedRobot(template, conductor);
    const handMeshes = meshes(robot.armR.hand);
    expect(handMeshes).toHaveLength(1);
    expect(handMeshes[0].parent).toBe(robot.armR.hand);
    const vertices = ends(batonVertices(robot, robot.armR.hand), new THREE.Vector3());
    const thickEnd = vertices[0];
    const tip = vertices.at(-1);
    expect(thickEnd.length()).toBeLessThan(0.15);
    expect(tip.length()).toBeGreaterThan(1.3);
    expect(tip.length()).toBeLessThan(1.6);
    expect(tip.z).toBeGreaterThan(1.2);
    expect(tip.y).toBeGreaterThan(0);
    expect(tip.y).toBeLessThan(0.5);
  });

  it('keeps every baton vertex above the floor at rest', () => {
    const robot = createRiggedRobot(template, conductor);
    const vertices = batonVertices(robot, robot.root);
    expect(Math.min(...vertices.map((vertex) => vertex.y))).toBeGreaterThan(0);
  });

  it('keeps the baton in its hand and its tip above the hand when conducting', () => {
    const robot = createRiggedRobot(template, conductor);
    robot.pose('R', 1.5, 1.1);
    const hand = robot.root.worldToLocal(world(robot.armR.hand));
    const vertices = ends(batonVertices(robot, robot.root), hand);
    expect(vertices[0].distanceTo(hand)).toBeLessThan(0.15);
    expect(vertices.at(-1).distanceTo(hand)).toBeGreaterThan(1.3);
    expect(vertices.at(-1).distanceTo(hand)).toBeLessThan(1.6);
    expect(vertices.at(-1).y).toBeGreaterThan(hand.y);
  });

  it('answers to the handles of the cast robot', () => {
    const robot = createRiggedRobot(template, conductor);
    expect(robot.root.name).toBe('Karajan Code');
    for (const handle of [robot.root, robot.hover, robot.head, robot.eyes, robot.armL.pivot, robot.armL.swing, robot.armL.hand, robot.armR.pivot, robot.armR.swing, robot.armR.hand]) {
      expect(handle.isObject3D).toBe(true);
    }
    for (const call of ['setGlow', 'setBlink', 'pose']) expect(robot[call]).toBeTypeOf('function');
  });

  it('holds its hands and head where the cast robot does, at rest and posed', () => {
    const rigged = createRiggedRobot(template, conductor);
    const cast = createKarajanRobot(conductor);
    for (const [arm, spread, forward] of [['L', 0, 0], ['L', 1.2, 0.5], ['R', 2.4, -0.3]]) {
      rigged.pose(arm, spread, forward);
      cast.pose(arm, spread, forward);
      expect(apart(rigged[`arm${arm}`].hand, cast[`arm${arm}`].hand), `${arm} ${spread} ${forward}`).toBeLessThan(1e-4);
    }
    expect(apart(rigged.head, cast.head)).toBeLessThan(1e-4);
    expect(apart(rigged.eyes, cast.eyes)).toBeLessThan(1e-4);
  });

  it('blinks and glows as the cast robot does', () => {
    const robot = createRiggedRobot(template, conductor);
    robot.setBlink(1);
    expect(robot.eyes.scale.y).toBeCloseTo(0.1);
    robot.setGlow(0.5);
    expect(robot.look('glow').emissiveIntensity).toBeCloseTo(1.2);
  });

  it("wears its own colours, never another robot's nor the template's", () => {
    const a = createRiggedRobot(template, conductor);
    const b = createRiggedRobot(template, rag);
    expect(a.look('accent')).not.toBe(b.look('accent'));
    expect(a.look('accent').color.getHex()).toBe(conductor.accent);
    expect(b.look('accent').color.getHex()).toBe(rag.accent);
    expect(a.look('bow').color.getHex()).toBe(conductor.bow);
    expect(b.look('bow').color.getHex()).toBe(rag.accent); // bow defaults to the accent, as in the cast
  });

  it('holds the baton in its right hand, which the stage may take away', () => {
    const robot = createRiggedRobot(template, conductor);
    expect(meshes(robot.armR.hand).length).toBeGreaterThan(0);
    robot.armR.hand.clear();
    expect(meshes(robot.armR.hand)).toEqual([]);
  });

  it('frees its baton and its shadow whole when it leaves: geometry, material and map', () => {
    const robot = createRiggedRobot(template, conductor);
    const props = meshes(robot.root).filter((m) => !m.isSkinnedMesh);
    const things = props.flatMap((m) => [m.geometry, m.material, m.material.map].filter(Boolean));
    expect(props.length).toBeGreaterThanOrEqual(2); // baton, shadow
    expect(things.some((t) => t.isTexture)).toBe(true);
    const disposed = new Set();
    for (const t of things) t.addEventListener('dispose', () => disposed.add(t));
    robot.dispose();
    expect(disposed.size).toBe(things.length);
  });

  it('draws in about a third of the calls of the cast robot, every mesh casting a shadow but the floor disc', () => {
    const rigged = meshes(createRiggedRobot(template, conductor).root);
    const cast = meshes(createKarajanRobot(conductor).root);
    expect(rigged.length * 2.5).toBeLessThan(cast.length);
    expect(rigged.filter((m) => m.isSkinnedMesh).every((m) => m.castShadow)).toBe(true);
  });
});

describe('the robot maker', () => {
  afterEach(() => useRobotMaker(createRobot));

  it("builds the cast's robot unless the board swaps it", () => {
    expect(makeRobot(conductor).hover.children.length).toBeGreaterThan(2);
    const maker = vi.fn(() => 'rigged');
    useRobotMaker(maker);
    expect(makeRobot(conductor)).toBe('rigged');
    expect(maker).toHaveBeenCalledWith(conductor);
  });

  it('is what the crew, the costumed pieces, the plumbers and the legend build their robots with', () => {
    for (const file of ['crew.js', 'costumed-piece.js', 'plumber.js', 'legend-portraits.js']) {
      const source = read(`../public/stage/${file}`);
      expect(source, file).toMatch(/makeRobot\(/);
      expect(source, file).not.toMatch(/createRobot\(/);
    }
    expect(read('../public/stage/legend-portraits.js')).toMatch(/import\s*\{[^}]*\bmakeRobot\b[^}]*\}\s*from\s*['"]\.\/robot-maker\.js['"]/);
  });

  it('is swapped by the board alone, behind ?rig=1, loading the rig by a dynamic import', () => {
    const main = read('../public/stage/main.js');
    expect(main).toMatch(/import\('\.\/board-only\/rigged-robot\.js'\)/);
    expect(main).toMatch(/rig/);
    expect(main).toMatch(/useRobotMaker\(/);
  });
});
