// KJC-TSK-1938 (ADR 0081 phase 2), codex on the one-mesh review: the template's merged body draws in
// Blender's look with a material of its own (rigged-robot.js mergeBody). A robot is cloned from the
// template, so it starts holding that same material: it must draw with the one it builds for itself and
// never free the template's when it leaves, or it would wear the template's colours instead of its own
// and the next robot would be cloned holding a freed material.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

import { createRiggedRobot, parseRiggedRobot } from '../public/stage/board-only/rigged-robot.js';

const look = { accent: 0x34e07f, bow: 0xeef1f6, name: 'Karajan Code' };

// Node has no canvas: the contact shadow paints on a context that accepts anything.
const context = () => new Proxy({}, { get: (target, key) => target[key] ?? (() => ({ addColorStop() {} })) });
beforeEach(() => vi.stubGlobal('document', { createElement: () => ({ getContext: context }) }));
afterEach(() => vi.unstubAllGlobals());

let template;
beforeAll(async () => {
  const bytes = readFileSync(new URL('../public/stage/board-only/robot.glb', import.meta.url));
  template = await parseRiggedRobot(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
});

/** The one skinned mesh of `root`, its body. */
const bodyOf = (root) => {
  const all = [];
  root.traverse((o) => { if (o.isSkinnedMesh) all.push(o); });
  expect(all).toHaveLength(1);
  return all[0];
};

describe("the template's own material", () => {
  it("is no robot's: each robot draws with the material it builds for itself", () => {
    const robot = createRiggedRobot(template, look);
    expect(bodyOf(robot.root).material).not.toBe(bodyOf(template).material);
  });

  it('stays when a robot leaves the floor', () => {
    const freed = vi.fn();
    bodyOf(template).material.addEventListener('dispose', freed);
    createRiggedRobot(template, look).dispose();
    expect(freed).not.toHaveBeenCalled();
  });
});
