import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as THREE from '../public/stage/three-stage.min.js';
import { createAgentsFloor } from '../public/stage/agents-floor.js';
import { createPlumbersFloor } from '../public/stage/plumbers-floor.js';
import { BUD_MS, HOST_WALK_MS } from '../public/stage/workers.js';

beforeEach(() => {
  const context = () => new Proxy({}, { get: (target, key) => target[key] ?? (() => ({ width: 10, addColorStop() {} })) });
  vi.stubGlobal('document', { createElement: () => ({ getContext: context, style: {} }) });
  vi.stubGlobal('innerWidth', 800);
  vi.stubGlobal('innerHeight', 600);
});
afterEach(() => vi.unstubAllGlobals());

it('reports the host size during teleport and at its desk', () => {
  const floor = createAgentsFloor({ scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), xOf: () => 0, zOf: () => 0 }, [], 0);
  floor.push({ type: 'agent-activity', agent: 'claude', role: 'host', phase: 'start', lane: 'a', id: 's1' }, 0);
  floor.frame(BUD_MS / 2);
  expect(floor.bodies()).toHaveLength(1);
  expect(floor.bodies()[0].size).toBeLessThan(1);
  floor.frame(BUD_MS + HOST_WALK_MS + 1);
  expect(floor.bodies()[0].size).toBe(1);
});

it('reports the plumber size during teleport and at its belt', () => {
  const floor = createPlumbersFloor(new THREE.Scene());
  const xOf = () => 0;
  const zOf = () => 0;
  const door = { x: 0, z: 0 };
  floor.update(new Map([['a', 'failed']]), 0);
  floor.frame(BUD_MS / 2, xOf, zOf, door);
  expect(floor.bodies()).toHaveLength(1);
  expect(floor.bodies()[0].size).toBeLessThan(1);
  floor.frame(BUD_MS + HOST_WALK_MS + 1, xOf, zOf, door);
  expect(floor.bodies()[0].size).toBe(1);
});
