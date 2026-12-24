// KJC-TSK-1944 (ADR 0081 phase 2), step 3: the agent figure from its Blender glb takes the place of
// agent-figure.js on the board, as the family robot did (stage-rigged-robot*.test.js): the same handles,
// posed where the primitive figure poses, painted in its agent's colour, in one skinned mesh plus its shadow.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

import { figureParts } from '../scripts/robot-parts.mjs';
import { createAgentFigure } from '../public/stage/agent-figure.js';
import { createRiggedFigure, parseRiggedFigure } from '../public/stage/board-only/rigged-robot.js';
import { makeFigure, useFigureMaker } from '../public/stage/robot-maker.js';
import * as THREE from '../public/stage/three-stage.min.js';

const claude = { color: 0xd97757, name: 'claude' };
const codex = { color: 0x10a37f, name: 'codex' };

const context = () => new Proxy({}, { get: (target, key) => target[key] ?? (() => ({ addColorStop() {} })) });
beforeEach(() => vi.stubGlobal('document', { createElement: () => ({ getContext: context }) }));
afterEach(() => vi.unstubAllGlobals());

const glb = () => {
  const bytes = readFileSync(new URL('../public/stage/board-only/agent-figure.glb', import.meta.url));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
};
const renamed = (from, to) => {
  const bytes = new Uint8Array(glb());
  const text = new TextDecoder('latin1').decode(bytes);
  for (let at = text.indexOf(`"${from}"`); at >= 0; at = text.indexOf(`"${from}"`, at + 1)) {
    bytes.set(new TextEncoder().encode(`"${to}"`), at);
  }
  return bytes.buffer;
};
const meshesOf = (root) => {
  const all = [];
  root.traverse((o) => { if (o.isMesh) all.push(o); });
  return all;
};
const world = (object) => {
  object.updateWorldMatrix(true, false);
  return object.getWorldPosition(new THREE.Vector3());
};
const apart = (a, b) => world(a).distanceTo(world(b));

let template;
beforeAll(async () => {
  template = await parseRiggedFigure(glb());
});

describe('the rigged agent figure', () => {
  it('answers to the handles of the primitive figure', () => {
    const figure = createRiggedFigure(template, claude);
    expect(figure.root.name).toBe('claude');
    for (const handle of [figure.root, figure.hover, figure.head, figure.eyes, figure.armL.pivot, figure.armL.swing, figure.armL.hand, figure.armR.pivot, figure.armR.swing, figure.armR.hand]) {
      expect(handle.isObject3D).toBe(true);
    }
    for (const call of ['setGlow', 'setBlink', 'pose', 'look', 'dispose']) expect(figure[call]).toBeTypeOf('function');
  });

  it('holds its hands and head where the primitive figure does, at rest and posed', () => {
    const rigged = createRiggedFigure(template, claude);
    const primitive = createAgentFigure(claude);
    for (const [arm, spread, forward] of [['L', 0, 0], ['L', 1.2, 0.5], ['R', 2.4, -0.3]]) {
      rigged.pose(arm, spread, forward);
      primitive.pose(arm, spread, forward);
      expect(apart(rigged[`arm${arm}`].hand, primitive[`arm${arm}`].hand), `${arm} ${spread} ${forward}`).toBeLessThan(1e-4);
    }
    expect(apart(rigged.head, primitive.head)).toBeLessThan(1e-4);
    expect(apart(rigged.eyes, primitive.eyes)).toBeLessThan(1e-4);
  });

  it('keeps every figure role and triangle in the parsed rig', () => {
    const figure = createRiggedFigure(template, claude);
    const expected = figureParts(createAgentFigure(claude));
    const body = meshesOf(figure.root).find((mesh) => mesh.isSkinnedMesh);
    const { index, drawRange } = body.geometry;
    const triangles = (index ? Math.min(index.count - drawRange.start, drawRange.count) : body.geometry.attributes.position.count) / 3;
    expect(triangles).toBe(expected.parts.reduce((sum, part) => sum + part.index.length / 3, 0));
    for (const role of ['paint', 'trim', 'dark', 'glow', 'metal', 'rubber', 'frame', 'led']) {
      expect(() => figure.look(role), role).not.toThrow();
      expect(figure.look(role), role).toBeDefined();
      expect(expected.materials[role], role).toBeDefined();
    }
  });

  it('draws in one skinned mesh and its shadow', () => {
    const meshes = meshesOf(createRiggedFigure(template, claude).root);
    expect(meshes.filter((m) => m.isSkinnedMesh)).toHaveLength(1);
    expect(meshes).toHaveLength(2);
  });

  it("is painted in its own agent's colour, its trim darker, never another figure's", () => {
    const a = createRiggedFigure(template, claude);
    const b = createRiggedFigure(template, codex);
    expect(a.look('paint').color.getHex()).toBe(claude.color);
    expect(a.look('trim').color.getHex()).toBe(new THREE.Color(claude.color).multiplyScalar(0.62).getHex());
    expect(b.look('paint').color.getHex()).toBe(codex.color);
    expect(a.look('dark').color.getHex()).toBe(0x1b2029);
  });

  it('blinks and glows as the primitive figure does', () => {
    const figure = createRiggedFigure(template, claude);
    figure.setBlink(1);
    expect(figure.eyes.scale.y).toBeCloseTo(0.1);
    expect(figure.look('glow').emissiveIntensity).toBeCloseTo(1.6);
    figure.setGlow(0.5);
    expect(figure.look('glow').emissiveIntensity).toBeCloseTo(0.8);
  });

  it('frees its skeleton and material when it leaves, never the shared geometry', () => {
    const figure = createRiggedFigure(template, claude);
    const [body] = meshesOf(figure.root).filter((m) => m.isSkinnedMesh);
    const disposed = new Set();
    for (const thing of [body.material, body.geometry]) thing.addEventListener('dispose', () => disposed.add(thing));
    const skeleton = vi.spyOn(body.skeleton, 'dispose');
    figure.dispose();
    expect(disposed).toEqual(new Set([body.material]));
    expect(skeleton).toHaveBeenCalled();
  });

  it('is refused when it loads without a bone the stage poses', async () => {
    await expect(parseRiggedFigure(renamed('armRHand', 'armRPaws'))).rejects.toThrow(/armRHand/);
  });

  it('is refused when it loads without a material the stage paints', async () => {
    await expect(parseRiggedFigure(renamed('paint', 'pain_'))).rejects.toThrow(/paint/);
  });
});

describe('the figure maker', () => {
  afterEach(() => useFigureMaker(createAgentFigure));

  it('builds the primitive figure unless the board swaps it', () => {
    expect(makeFigure(claude).hover.children.length).toBeGreaterThan(2);
    const maker = vi.fn(() => 'rigged');
    useFigureMaker(maker);
    expect(makeFigure(claude)).toBe('rigged');
    expect(maker).toHaveBeenCalledWith(claude);
  });

  it('is what the agents floor and the legend portraits build their figures with', () => {
    for (const file of ['agents-floor.js', 'legend-portraits.js']) {
      const source = readFileSync(new URL(`../public/stage/${file}`, import.meta.url), 'utf8');
      expect(source, file).toMatch(/makeFigure\(/);
      expect(source, file).not.toMatch(/createAgentFigure\(/);
    }
  });

  it('is swapped by the board alone, with the rig, by a dynamic import', () => {
    const main = readFileSync(new URL('../public/stage/main.js', import.meta.url), 'utf8');
    expect(main).toMatch(/useFigureMaker\(/);
    expect(main).toMatch(/import\('\.\/board-only\/rigged-robot\.js'\)/);
  });
});
