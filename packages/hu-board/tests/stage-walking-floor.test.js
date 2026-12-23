import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as THREE from '../public/stage/three-stage.min.js';
import { createAgentsFloor } from '../public/stage/agents-floor.js';
import { createAgentFigure } from '../public/stage/agent-figure.js';
import { useFigureMaker } from '../public/stage/robot-maker.js';
import { BUD_MS, HOST_WALK_MS } from '../public/stage/workers.js';

let robots;
beforeEach(() => {
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => new Proxy({}, { get: () => () => ({ width: 10, addColorStop() {} }) }), style: {} }) });
  vi.stubGlobal('innerWidth', 800);
  vi.stubGlobal('innerHeight', 600);
  robots = [];
  useFigureMaker((look) => { const robot = createAgentFigure(look); robots.push(robot); return robot; });
});
afterEach(() => { vi.unstubAllGlobals(); useFigureMaker(createAgentFigure); });

it('keeps a foot on the floor while the walking body bobs', () => {
  const floor = createAgentsFloor({ scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), xOf: () => 0, zOf: () => 0, still: true }, [], 0);
  floor.push({ type: 'agent-activity', agent: 'claude', role: 'host', phase: 'start', id: 'a', lane: 'main' }, 0);
  const heights = [];
  for (let i = 0; i < 25; i += 1) {
    floor.frame(BUD_MS + HOST_WALK_MS / 2 + i * 20);
    const robot = robots[0];
    const feet = [robot.legL, robot.legR].map((leg) => robot.hover.position.y + leg.position.y);
    expect(Math.abs(Math.min(...feet))).toBeLessThanOrEqual(1e-6);
    expect(Math.min(...feet)).toBeGreaterThanOrEqual(-1e-6);
    heights.push(robot.hover.position.y);
  }
  expect(Math.max(...heights)).toBeGreaterThan(0);
});

it('takes steps while walking and rests both feet and hover when typing or waiting', () => {
  const floor = createAgentsFloor({ scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), xOf: () => 0, zOf: () => 0, still: true }, [], 0);
  const start = { type: 'agent-activity', agent: 'claude', role: 'host', phase: 'start', id: 'a', lane: 'main' };
  floor.push(start, 0);
  floor.frame(BUD_MS + HOST_WALK_MS / 2);
  const robot = robots[0];
  expect(robot.legL?.isObject3D).toBe(true);
  expect(Math.abs(robot.legL.position.z) + Math.abs(robot.legR.position.z) + robot.legL.position.y + robot.legR.position.y).toBeGreaterThan(0);
  const t = BUD_MS + HOST_WALK_MS + 1;
  floor.frame(t);
  expect(robot.hover.position.y).toBeCloseTo(0);
  expect(robot.legL.position.y).toBeCloseTo(0);
  expect(robot.legR.position.y).toBeCloseTo(0);
  expect(robot.legL.position.z).toBeCloseTo(0);
  expect(robot.legR.position.z).toBeCloseTo(0);
  floor.push({ ...start, phase: 'end', waits: 'person' }, t + 20);
  floor.frame(t + 20);
  expect(robot.hover.position.y).toBeCloseTo(0);
  expect(robot.legL.position.y).toBeCloseTo(0);
  expect(robot.legR.position.y).toBeCloseTo(0);
});
