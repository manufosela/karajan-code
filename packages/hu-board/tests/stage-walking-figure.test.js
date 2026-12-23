import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from '../public/stage/three-stage.min.js';
import { createAgentFigure } from '../public/stage/agent-figure.js';
import { createRiggedFigure, parseRiggedFigure, parseRiggedRobot } from '../public/stage/board-only/rigged-robot.js';
import { figureParts } from '../scripts/robot-parts.mjs';
import { createGentle } from '../public/stage/gentle.js';

const look = { color: 0xd97757, name: 'agent' };
const bytesOf = (name) => {
  const bytes = readFileSync(new URL(`../public/stage/board-only/${name}.glb`, import.meta.url));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
};
const renamed = (name) => {
  const bytes = new Uint8Array(bytesOf('agent-figure'));
  const text = new TextDecoder('latin1').decode(bytes);
  const at = text.indexOf(`"${name}"`);
  if (at >= 0) bytes.set(new TextEncoder().encode(`"${name.slice(0, -1)}_"`), at);
  return bytes.buffer;
};
beforeEach(() => vi.stubGlobal('document', { createElement: () => ({ getContext: () => new Proxy({}, { get: () => () => ({ addColorStop() {} }) }) }) }));
afterEach(() => vi.unstubAllGlobals());

describe('walking figure handles', () => {
  it('moves only the chosen leg from rest for primitive and rigged figures', async () => {
    const figures = [createAgentFigure(look), createRiggedFigure(await parseRiggedFigure(bytesOf('agent-figure')), look)];
    for (const figure of figures) {
      expect(figure.legL?.isObject3D).toBe(true);
      expect(figure.legR?.isObject3D).toBe(true);
      expect(figure.legL.position.x).toBeCloseTo(-0.26);
      expect(figure.legR.position.x).toBeCloseTo(0.26);
      const before = [figure.legL.position.clone(), figure.legR.position.clone(), figure.head.position.clone(), figure.hover.position.clone()];
      expect(new THREE.Box3().setFromObject(figure.hover).min.y).toBeCloseTo(0, 3);
      figure.step('L', 0.2, 0.1);
      expect(figure.legL.position.x).toBeCloseTo(before[0].x);
      expect(figure.legL.position.y).toBeCloseTo(before[0].y + 0.1);
      expect(Math.abs(figure.legL.position.z - before[0].z)).toBeCloseTo(0.2);
      expect(figure.legR.position.toArray()).toEqual(before[1].toArray());
      expect(figure.head.position.toArray()).toEqual(before[2].toArray());
      expect(figure.hover.position.toArray()).toEqual(before[3].toArray());
      figure.step('L', 0, 0);
      expect(figure.legL.position.toArray()).toEqual(before[0].toArray());
    }
  });

  it('lists both legs under hover and puts their geometry on them', () => {
    const { bones, parts } = figureParts(createAgentFigure(look));
    for (const name of ['legL', 'legR']) {
      expect(bones.find((bone) => bone.name === name)?.parent).toBe('hover');
      expect(parts.filter((part) => part.bone === name).length).toBeGreaterThanOrEqual(3);
    }
  });

  it('refuses a figure missing either leg while the robot still parses', async () => {
    for (const name of ['legL', 'legR']) await expect(parseRiggedFigure(renamed(name))).rejects.toThrow(new RegExp(name));
    await expect(parseRiggedRobot(bytesOf('robot'))).resolves.toBeDefined();
  });
});

it('blends optional legs across a change of activity and retains old callers', () => {
  const mover = createGentle();
  const pose = (doing, legs) => ({ yaw: 0, L: [0, 0], R: [0, 0], doing, ...(legs && { legs }) });
  expect(mover.settle(pose('wait', [0, 0, 0, 0]), 0).legs).toEqual([0, 0, 0, 0]);
  const target = pose('walk', [0.3, 0.14, -0.3, 0]);
  expect(mover.settle(target, 1).legs).toEqual([0, 0, 0, 0]);
  const middle = mover.settle(target, 151).legs;
  expect(middle[0]).toBeGreaterThan(0);
  expect(middle[0]).toBeLessThan(0.3);
  expect(mover.settle(target, 301).legs).toEqual(target.legs);
  expect(createGentle().settle(pose('wait'), 0)).toMatchObject(pose('wait'));
});
