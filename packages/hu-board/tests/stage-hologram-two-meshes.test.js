// KJC-TSK-2022: this file keeps its name from the hologram it replaced.
import { describe, expect, it } from 'vitest';
import * as THREE from '../public/stage/three-stage.min.js';
import { robotFor } from '../public/stage/agents-floor.js';

globalThis.document ??= {
  createElement: () => ({ getContext: () => new Proxy({}, { get: (target, key) => target[key] ?? (() => ({ width: 10, addColorStop() {} })) }) }),
};

const worker = { agent: 'claude', role: 'host', lane: 'a', model: 'claude-opus-5-5', effort: 'medium' };
const meshesOf = (root) => {
  const meshes = [];
  root.traverse((object) => { if (object.isMesh) meshes.push(object); });
  return meshes;
};

describe('a host without extra light or meshes', () => {
  it.each([{ color: '#3366ff' }, { color: null }, null])('draws like a coder for avatar %j', (avatar) => {
    const host = robotFor(worker, avatar, { login: null });
    const coder = robotFor({ ...worker, role: 'coder' }, avatar, { login: null });
    const meshes = meshesOf(host.root);
    expect(meshes).toHaveLength(meshesOf(coder.root).length);
    expect(meshes.flatMap((mesh) => Array.isArray(mesh.material) ? mesh.material : [mesh.material])
      .some((material) => material.blending === THREE.AdditiveBlending)).toBe(false);
  });
});
