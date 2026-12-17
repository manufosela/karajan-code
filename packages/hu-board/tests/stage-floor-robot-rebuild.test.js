// KJC-TSK-1978 (ADR 0081): the floor keeps a worker's robot from frame to frame while it wears what its model and
// effort ask for, and builds it again when its host switches model mid-session, since what the rigged body took in
// cannot come out. KJC-TSK-1866: a session that rests leaves no robot; it gets one again once it works.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createAgentsFloor } from '../public/stage/agents-floor.js';
import { createAgentFigure } from '../public/stage/agent-figure.js';
import { useFigureMaker } from '../public/stage/robot-maker.js';
import { attireKey } from '../public/stage/attire.js';
import { BUD_MS, HOST_WALK_MS } from '../public/stage/workers.js';
// The same module the stage's bare `three` resolves to (vitest.config.js aliases it).
import * as THREE from '../public/stage/three-stage.min.js';

// A canvas whose 2D context answers every call, which is also an element a label can style (screen.js tagAt).
const context = () => new Proxy({}, { get: (target, key) => target[key] ?? (() => ({ width: 10, addColorStop() {} })) });
let built;
beforeEach(() => {
  vi.stubGlobal('document', { createElement: () => ({ getContext: context, style: {} }) });
  vi.stubGlobal('innerWidth', 800);
  vi.stubGlobal('innerHeight', 600);
  built = [];
  useFigureMaker((look) => {
    const robot = createAgentFigure(look);
    built.push(robot);
    return robot;
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  useFigureMaker(createAgentFigure);
});

const AT_DESK = BUD_MS + HOST_WALK_MS + 1; // teleported in and walked to its desk: no beam over it
const opus = { model: 'claude-opus-5-5', effort: 'medium' };
const start = (extra = {}) => ({ type: 'agent-activity', agent: 'claude', role: 'host', phase: 'start', lane: 'a', id: 's1', ...opus, ...extra });

/** A floor whose host started at 0 and has been drawn once, at its desk. */
function floorWithHost() {
  const scene = new THREE.Scene();
  const floor = createAgentsFloor({ scene, camera: new THREE.PerspectiveCamera(), xOf: () => 0, zOf: () => 0 }, [], 0);
  floor.push(start(), 0);
  floor.frame(AT_DESK);
  return { scene, floor };
}

describe('a host robot on the floor', () => {
  it('is kept from frame to frame while its model and effort stay', () => {
    const { scene, floor } = floorWithHost();
    floor.frame(AT_DESK + 100);
    expect(built).toHaveLength(1);
    expect(scene.children).toContain(built[0].root);
    expect(built[0].attire.key).toBe(attireKey(opus));
  });

  it('is built again, dressed for the new model, when its host switches model; the old one leaves', () => {
    const { scene, floor } = floorWithHost();
    floor.push(start({ model: 'claude-haiku-5-5' }), AT_DESK + 50);
    floor.frame(AT_DESK + 100);
    expect(built).toHaveLength(2);
    expect(scene.children).not.toContain(built[0].root);
    expect(scene.children).toContain(built[1].root);
    expect(built[1].attire.key).toBe(attireKey({ ...opus, model: 'claude-haiku-5-5' }));
  });

  it('leaves while its session rests and is built again once it works', () => {
    const { scene, floor } = floorWithHost();
    floor.push({ ...start(), phase: 'end', waits: 'rest' }, AT_DESK + 50);
    floor.frame(AT_DESK + 100);
    expect(scene.children).not.toContain(built[0].root);
    floor.push(start(), AT_DESK + 150);
    floor.frame(AT_DESK + 200);
    expect(built).toHaveLength(2);
    expect(scene.children).toContain(built[1].root);
  });
});
