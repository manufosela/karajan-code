// KJC-TSK-1962: what a rigged robot's absorb leaves out of its body, and the live looks it answers with.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

import { createRiggedRobot, parseRiggedRobot } from '../public/stage/board-only/rigged-robot.js';
import * as THREE from '../public/stage/three-stage.min.js';

const context = () => new Proxy({}, { get: (target, key) => target[key] ?? (() => ({ width: 10, addColorStop() {} })) });
beforeEach(() => vi.stubGlobal('document', { createElement: () => ({ getContext: context }) }));
afterEach(() => vi.unstubAllGlobals());

let template;
beforeAll(async () => {
  const bytes = readFileSync(new URL('../public/stage/board-only/robot.glb', import.meta.url));
  template = await parseRiggedRobot(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
});

const box = (material) => new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), material);
const standard = (extra) => new THREE.MeshStandardMaterial(extra);

describe('a rigged robot absorbing what a build hangs on it', () => {
  it('leaves on its bone what the body cannot draw', () => {
    const robot = createRiggedRobot(template, { accent: 0x34e07f, name: 'r' });
    const textured = box(standard({ map: new THREE.Texture() }));
    const glass = box(standard({ transparent: true }));
    const basic = box(new THREE.MeshBasicMaterial());
    const hidden = box(standard());
    hidden.visible = false;
    const looks = robot.absorb(() => robot.head.add(textured, glass, basic, hidden));
    for (const mesh of [textured, glass, basic, hidden]) {
      expect(mesh.parent).not.toBeNull();
      expect(looks.has(mesh.material)).toBe(false);
    }
  });

  it('answers a look per absorbed material that the body draws live', () => {
    const robot = createRiggedRobot(template, { accent: 0x34e07f, name: 'r' });
    const red = standard({ color: 0xff0000 });
    const cloth = box(red);
    const look = robot.absorb(() => robot.head.add(cloth)).get(red);
    expect(cloth.parent).toBeNull();
    const body = robot.root.getObjectByName('body');
    const shader = { vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader, uniforms: {} };
    body.material.onBeforeCompile(shader);
    look.color.setHex(0x0000ff);
    expect(shader.uniforms.roleColor.value.map((c) => c.getHex())).toContain(0x0000ff);
  });
});
