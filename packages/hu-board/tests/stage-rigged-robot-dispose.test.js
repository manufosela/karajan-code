// KJC-TSK-1938 (ADR 0081 phase 2), from the review of #5718: a rigged robot that leaves the floor (a plumber
// whose pipeline recovered) frees what it owns: its cloned skeletons' bone textures, its own accent, bow and
// glow materials, its baton and its shadow; then (codex on #5718) every material it cloned, and the props the
// stage hangs on it later. The geometry every rigged robot shares with the template stays, or the next robot
// would upload it again.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import * as THREE from '../public/stage/three-stage.min.js';

import { dispose } from '../public/stage/agents-floor.js';
import { createRiggedRobot, parseRiggedRobot } from '../public/stage/board-only/rigged-robot.js';

const look = { accent: 0x34e07f, bow: 0xeef1f6, name: 'plumber' };

// Node has no canvas: the contact shadow paints on a context that accepts anything.
const context = () => new Proxy({}, { get: (target, key) => target[key] ?? (() => ({ addColorStop() {} })) });
beforeEach(() => vi.stubGlobal('document', { createElement: () => ({ getContext: context }) }));
afterEach(() => vi.unstubAllGlobals());

let template;
beforeAll(async () => {
  const bytes = readFileSync(new URL('../public/stage/board-only/robot.glb', import.meta.url));
  template = await parseRiggedRobot(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
});

const skinned = (root) => {
  const all = [];
  root.traverse((o) => { if (o.isSkinnedMesh) all.push(o); });
  return all;
};
/** Spies on the 'dispose' event of each thing, returns which were disposed. */
const watch = (things) => {
  const disposed = new Set();
  for (const thing of things) thing.addEventListener('dispose', () => disposed.add(thing));
  return disposed;
};

describe('a rigged robot leaving the floor', () => {
  it('frees its skeletons and every material it cloned for itself', () => {
    const robot = createRiggedRobot(template, look);
    const meshes = skinned(robot.root);
    const skeletons = meshes.map((m) => vi.spyOn(m.skeleton, 'dispose'));
    const own = meshes.map((m) => m.material);
    expect(own).toHaveLength(1); // one body, one material per robot (stage-rigged-robot-one-mesh)
    const disposed = watch(own);
    robot.dispose();
    for (const spy of skeletons) expect(spy).toHaveBeenCalled();
    expect([...disposed].toSorted()).toEqual(own.toSorted());
  });

  it("frees the props the stage hangs on it after it was built (the plumber's hat and wrench)", () => {
    const robot = createRiggedRobot(template, look);
    const hat = new THREE.Mesh(new THREE.SphereGeometry(0.2), new THREE.MeshStandardMaterial());
    robot.head.add(hat);
    const baton = [];
    robot.armR.hand.traverse((o) => { if (o.isMesh) baton.push(o.geometry, o.material); });
    expect(baton.length).toBeGreaterThan(0);
    robot.armR.hand.clear();
    const wrench = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.5, 0.1), new THREE.MeshStandardMaterial());
    robot.armR.hand.add(wrench);
    const disposed = watch([hat.geometry, hat.material, wrench.geometry, wrench.material]);
    const batonDisposed = watch(baton);
    robot.dispose();
    expect(disposed.size).toBe(4);
    // codex on the review: the baton the hand let go of is still this robot's, and is freed too.
    expect(batonDisposed.size).toBe(baton.length);
  });

  it('frees each thing once, even when it is reached twice', () => {
    const robot = createRiggedRobot(template, look);
    const counts = new Map();
    robot.root.traverse((o) => {
      for (const thing of [o.geometry, o.material].filter(Boolean)) {
        if (!counts.has(thing)) thing.addEventListener('dispose', () => counts.set(thing, counts.get(thing) + 1));
        counts.set(thing, 0);
      }
    });
    robot.dispose();
    const freed = [...counts].filter(([thing]) => !skinned(robot.root).some((m) => m.geometry === thing));
    expect(freed.every(([, n]) => n === 1)).toBe(true);
  });

  it('leaves the geometry it shares with the template and with other robots', () => {
    const robot = createRiggedRobot(template, look);
    const other = createRiggedRobot(template, look);
    const disposed = watch(skinned(robot.root).map((m) => m.geometry));
    robot.dispose();
    expect(disposed.size).toBe(0);
    expect(skinned(other.root).every((m) => m.skeleton.bones.length > 0)).toBe(true);
  });

  it('is what the floor calls when a robot leaves', () => {
    const robot = createRiggedRobot(template, look);
    const own = vi.spyOn(robot, 'dispose');
    dispose(robot);
    expect(own).toHaveBeenCalledOnce();
  });
});
