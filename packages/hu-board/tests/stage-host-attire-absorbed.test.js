// KJC-TSK-1978 (ADR 0081, decided by the maintainer on 2026-12-17): a host or subagent built on the rigged
// figure draws its model's accessory and its backpack inside its body; when its model or effort changes, the
// floor builds its figure again with the new accessory inside, since what the body took in cannot come out.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

import { createRiggedFigure, parseRiggedFigure } from '../public/stage/board-only/rigged-robot.js';
import { createAgentFigure } from '../public/stage/agent-figure.js';
import { useFigureMaker } from '../public/stage/robot-maker.js';
import { attireKey } from '../public/stage/attire.js';
import { HOST_SCALE } from '../public/stage/host-look.js';
import { robotFor, wearsOther } from '../public/stage/agents-floor.js';

const context = () => new Proxy({}, { get: (target, key) => target[key] ?? (() => ({ width: 10, addColorStop() {} })) });
beforeEach(() => vi.stubGlobal('document', { createElement: () => ({ getContext: context }) }));
afterEach(() => {
  vi.unstubAllGlobals();
  useFigureMaker(createAgentFigure);
});

let template;
beforeAll(async () => {
  const bytes = readFileSync(new URL('../public/stage/board-only/agent-figure.glb', import.meta.url));
  template = await parseRiggedFigure(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
});

const host = { agent: 'claude', role: 'host', lane: 'a', model: 'claude-opus-5-5', effort: 'medium' };
const avatar = { emblem: 'fox', color: '#3366ff', login: null };
const me = { login: null };
const rigged = () => useFigureMaker((look) => createRiggedFigure(template, look));
const meshesOf = (root) => {
  const all = [];
  root.traverse((o) => { if (o.isMesh) all.push(o); });
  return all;
};
const plainApart = (robot) => meshesOf(robot.root).filter((m) => !m.isSkinnedMesh && m.material.type === 'MeshStandardMaterial');
const bodyVertices = (robot) => robot.root.getObjectByName('body').geometry.attributes.position.count;

describe('a host on the rigged figure', () => {
  it('draws its accessory and its backpack inside its body', () => {
    rigged();
    const robot = robotFor(host, avatar, me);
    expect(plainApart(robot)).toHaveLength(0);
    expect(bodyVertices(robot)).toBeGreaterThan(template.getObjectByName('body').geometry.attributes.position.count);
    expect(robot.attire.key).toBe(attireKey(host));
  });

  it('keeps the host scale for avatars with or without a colour', () => {
    for (const choice of [null, { color: null }, avatar]) {
      const robot = robotFor(host, choice, me);
      const other = robotFor({ ...host, role: 'coder' }, choice, me);
      expect(robot.root.scale.x / other.root.scale.x).toBeCloseTo(HOST_SCALE);
      expect(robot.hologram).toBeUndefined();
      expect(meshesOf(robot.root).filter((m) => m.material.map && m.parent !== robot.root)).toHaveLength(0);
    }
  });

  it('wears a different accessory per model, each inside its body', () => {
    rigged();
    const opus = robotFor(host, avatar, me);
    const haiku = robotFor({ ...host, model: 'claude-haiku-5-5' }, avatar, me);
    expect(plainApart(haiku)).toHaveLength(0);
    expect(bodyVertices(haiku)).not.toBe(bodyVertices(opus));
  });

  it('has no hologram or textured emblem plates', () => {
    rigged();
    const robot = robotFor(host, avatar, me);
    expect(robot.hologram).toBeUndefined();
    expect(meshesOf(robot.root).filter((m) => m.material.map && m.parent !== robot.root)).toHaveLength(0);
  });
});

describe('a robot whose model or effort changes', () => {
  it('wears another accessory than its worker asks for, so the floor builds it again', () => {
    rigged();
    const robot = robotFor(host, avatar, me);
    expect(wearsOther(robot, host)).toBe(false);
    expect(wearsOther(robot, { ...host, model: 'claude-haiku-5-5' })).toBe(true);
    expect(wearsOther(robot, { ...host, effort: 'high' })).toBe(true);
  });

  it('is dropped and built again by the floor, before it is dressed', () => {
    const floor = readFileSync(new URL('../public/stage/agents-floor.js', import.meta.url), 'utf8');
    const floorBody = floor.slice(floor.indexOf('export function createAgentsFloor'));
    const check = floorBody.indexOf('wearsOther(robot, worker)');
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(floorBody.indexOf('robotFor(worker'));
  });

  it('dresses the primitive figure as before, its accessory on its head', () => {
    const robot = robotFor(host, avatar, me);
    expect(robot.attire.group.parent).toBe(robot.head);
    expect(robot.attire.key).toBe(attireKey(host));
  });
});
