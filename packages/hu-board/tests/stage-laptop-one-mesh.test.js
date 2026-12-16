// KJC-TSK-1973 (ADR 0081): an agent's laptop draws its shell, its keyboard and its lid as one mesh
// coloured by role (role-merge.js), and its lit screen apart: 2 draw calls instead of 4 for every robot
// that types. Same triangles in the same place; the code on its screen still scrolls.
import { describe, expect, it } from 'vitest';
import * as THREE from '../public/stage/three-stage.min.js';

// The screen paints on a canvas: a stand-in that only takes the calls.
globalThis.document ??= {
  createElement: () => ({ width: 0, height: 0, getContext: () => new Proxy({ measureText: () => ({ width: 0 }) }, { get: (t, k) => t[k] ?? (() => {}), set: () => true }) }),
};
const { createLaptop } = await import('../public/stage/laptop.js');

const drawn = (root) => {
  const out = [];
  root.traverseVisible((o) => { if (o.isMesh) out.push(o); });
  return out;
};
const triangles = (meshes) => meshes.reduce((n, m) => n + (m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count) / 3, 0);
const rounded = (v) => v.toArray().map((x) => Math.round(x * 1e4) / 1e4);

describe("an agent's laptop", () => {
  const laptop = createLaptop(0x7fb3ff);
  laptop.updateMatrixWorld(true);
  const meshes = drawn(laptop);

  it('draws two meshes: its body coloured by role and its lit screen', () => {
    expect(meshes).toHaveLength(2);
    const [screen] = meshes.filter((m) => m.material.map);
    const [body] = meshes.filter((m) => !m.material.map);
    expect(screen).toBeDefined();
    expect(body.geometry.attributes.role).toBeDefined();
    expect(new Set(body.geometry.attributes.role.array).size).toBe(2); // shell and keyboard
  });

  it('keeps the same triangles in the same place as its four parts drew', () => {
    expect(triangles(meshes)).toBe(28);
    const box = new THREE.Box3().setFromObject(laptop);
    expect(rounded(box.min)).toEqual([-0.65, 0.595, 0.75]);
    expect(rounded(box.max)).toEqual([0.65, 1.4001, 1.5673]);
  });

  it('keeps the shell and keyboard colours and roughness', () => {
    const [body] = meshes.filter((m) => !m.material.map);
    const shader = { vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader, uniforms: {} };
    body.material.onBeforeCompile(shader);
    expect(shader.uniforms.roleColor.value.map((c) => c.getHex()).toSorted()).toEqual([0x151a20, 0x2a3038]);
    expect([...shader.uniforms.roleSurface.value].filter((_, i) => i % 4 === 0).toSorted()).toEqual([0.5, 0.8].map(Math.fround));
  });

  it('still scrolls the code on its screen', () => {
    const [screen] = meshes.filter((m) => m.material.map);
    laptop.userData.scroll(0.25);
    expect(screen.material.map.offset.y).toBe(0.25);
  });
});
