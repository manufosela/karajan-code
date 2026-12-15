// KJC-TSK-1938 (ADR 0081 phase 2), codex on #5718: the props a rigged robot builds for itself stay its own
// once the stage takes them off it, and leave with it. The baton is covered in stage-rigged-robot-dispose;
// here, its contact shadow, taken off the robot before it leaves.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

import { createRiggedRobot, parseRiggedRobot } from '../public/stage/board-only/rigged-robot.js';

// Node has no canvas: the contact shadow paints on a context that accepts anything.
const context = () => new Proxy({}, { get: (target, key) => target[key] ?? (() => ({ addColorStop() {} })) });
beforeEach(() => vi.stubGlobal('document', { createElement: () => ({ getContext: context }) }));
afterEach(() => vi.unstubAllGlobals());

let template;
beforeAll(async () => {
  const bytes = readFileSync(new URL('../public/stage/board-only/robot.glb', import.meta.url));
  template = await parseRiggedRobot(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
});

describe('a rigged robot leaving the floor without its shadow', () => {
  it('still frees the contact shadow it built, geometry and material', () => {
    const robot = createRiggedRobot(template, { accent: 0x34e07f, name: 'plumber' });
    const shadow = robot.root.children.find((o) => o.isMesh && !o.isSkinnedMesh);
    expect(shadow?.geometry.type).toBe('PlaneGeometry');
    robot.root.remove(shadow);
    const disposed = new Set();
    for (const thing of [shadow.geometry, shadow.material]) thing.addEventListener('dispose', () => disposed.add(thing));
    robot.dispose();
    expect(disposed).toEqual(new Set([shadow.geometry, shadow.material]));
  });
});
