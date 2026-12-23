import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import * as THREE from '../public/stage/three-stage.min.js';
import { createAgentsFloor } from '../public/stage/agents-floor.js';
import { createAgentFigure } from '../public/stage/agent-figure.js';
import { useFigureMaker } from '../public/stage/robot-maker.js';
import { BUD_MS, HOST_WALK_MS, TYPING_YAW } from '../public/stage/workers.js';

const context = () => new Proxy({}, { get: (target, key) => target[key] ?? (() => ({ width: 10, addColorStop() {} })) });
let robots;
beforeEach(() => {
  vi.stubGlobal('document', { createElement: () => ({ getContext: context, style: {} }) });
  vi.stubGlobal('innerWidth', 800);
  vi.stubGlobal('innerHeight', 600);
  robots = [];
  useFigureMaker((look) => { const robot = createAgentFigure(look); robots.push(robot); return robot; });
});
afterEach(() => { vi.unstubAllGlobals(); useFigureMaker(createAgentFigure); });

it('turns each robot gently from typing to waiting, without turning another robot', () => {
  const floor = createAgentsFloor({ scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), xOf: () => 0, zOf: () => 0 }, [], 0);
  const start = (id) => ({ type: 'agent-activity', agent: 'claude', role: 'host', phase: 'start', id, lane: 'main' });
  floor.push(start('a'), 0);
  floor.push(start('b'), 0);
  const t = BUD_MS + HOST_WALK_MS + 1;
  floor.frame(t);
  expect(robots).toHaveLength(2);
  expect(robots[0].root.rotation.y).toBeCloseTo(TYPING_YAW);
  floor.push({ ...start('a'), phase: 'end', waits: 'person' }, t + 20);
  floor.frame(t + 20);
  floor.frame(t + 40);
  expect(robots[0].root.rotation.y).toBeGreaterThan(0);
  expect(robots[0].root.rotation.y).toBeLessThan(TYPING_YAW);
  expect(robots[1].root.rotation.y).toBeCloseTo(TYPING_YAW);
});
