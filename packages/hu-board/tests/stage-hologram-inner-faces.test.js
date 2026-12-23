// KJC-TSK-2022: this file keeps its name from the hologram it replaced.
import { describe, expect, it } from 'vitest';
import * as THREE from '../public/stage/three-stage.min.js';
import { robotFor } from '../public/stage/agents-floor.js';

globalThis.document ??= {
  createElement: () => ({ getContext: () => new Proxy({}, { get: (target, key) => target[key] ?? (() => ({ width: 10, addColorStop() {} })) }) }),
};

const worker = { agent: 'claude', role: 'host', lane: 'a', model: 'claude-opus-5-5', effort: 'medium' };
const top = (robot) => {
  robot.root.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(robot.root, true).max.y / robot.root.scale.y;
};

describe('a host with nothing floating above its head', () => {
  it.each([{ color: '#3366ff' }, { color: null }, null])('has the same unscaled top as a coder for avatar %j', (avatar) => {
    const host = robotFor(worker, avatar, { login: null });
    const coder = robotFor({ ...worker, role: 'coder' }, avatar, { login: null });
    expect(Math.abs(top(host) - top(coder))).toBeLessThanOrEqual(0.01);
  });
});
