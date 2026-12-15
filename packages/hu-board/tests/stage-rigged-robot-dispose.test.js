// KJC-TSK-1938 (ADR 0081 phase 2), from the review of #5718: a rigged robot that leaves the floor (a plumber
// whose pipeline recovered) frees what it owns: its cloned skeletons' bone textures, its own accent, bow and
// glow materials, its baton and its shadow. What every rigged robot shares with the template (geometry and
// the other materials) stays, or the next robot would upload it again.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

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
  it('frees its skeletons and the materials it owns', () => {
    const robot = createRiggedRobot(template, look);
    const meshes = skinned(robot.root);
    const skeletons = meshes.map((m) => vi.spyOn(m.skeleton, 'dispose'));
    const own = meshes.filter((m) => ['accent', 'bow', 'glow'].includes(m.material.name)).map((m) => m.material);
    const disposed = watch(own);
    robot.dispose();
    for (const spy of skeletons) expect(spy).toHaveBeenCalled();
    expect([...disposed].toSorted()).toEqual(own.toSorted());
  });

  it("leaves what it shares with the template and with other robots", () => {
    const robot = createRiggedRobot(template, look);
    const other = createRiggedRobot(template, look);
    const shared = skinned(robot.root).flatMap((m) => [m.geometry, ...(['accent', 'bow', 'glow'].includes(m.material.name) ? [] : [m.material])]);
    const disposed = watch(shared);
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
