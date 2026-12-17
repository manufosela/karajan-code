// KJC-TSK-1977 (ADR 0081): the rigged agent figure absorbs what a build hangs on its bones, as the family
// robot does (stage-rigged-robot-absorb.test.js): the host's accessory and backpack stop being draw calls apart.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

import { createRiggedFigure, parseRiggedFigure } from '../public/stage/board-only/rigged-robot.js';
import * as THREE from '../public/stage/three-stage.min.js';

const context = () => new Proxy({}, { get: (target, key) => target[key] ?? (() => ({ width: 10, addColorStop() {} })) });
beforeEach(() => vi.stubGlobal('document', { createElement: () => ({ getContext: context }) }));
afterEach(() => vi.unstubAllGlobals());

let template;
beforeAll(async () => {
  const bytes = readFileSync(new URL('../public/stage/board-only/agent-figure.glb', import.meta.url));
  template = await parseRiggedFigure(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
});

const claude = { color: 0xd97757, name: 'claude' };
const box = (material) => new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), material);
const standard = (extra) => new THREE.MeshStandardMaterial(extra);
const bodyOf = (figure) => figure.root.getObjectByName('body');
const meshes = (root) => {
  const all = [];
  root.traverse((o) => { if (o.isMesh) all.push(o); });
  return all;
};

describe('a rigged agent figure absorbing what a build hangs on it', () => {
  it('draws a plain cloth inside its body, with a live look for its material', () => {
    const figure = createRiggedFigure(template, claude);
    const before = bodyOf(figure).geometry.attributes.position.count;
    const red = standard({ color: 0xff0000 });
    const cloth = box(red);
    const look = figure.absorb(() => figure.head.add(cloth)).get(red);
    expect(cloth.parent).toBeNull();
    expect(meshes(figure.root)).toHaveLength(2); // the body and its shadow, as before
    expect(bodyOf(figure).geometry.attributes.position.count).toBe(before + cloth.geometry.attributes.position.count);
    const shader = { vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader, uniforms: {} };
    bodyOf(figure).material.onBeforeCompile(shader);
    look.color.setHex(0x0000ff);
    expect(shader.uniforms.roleColor.value.map((c) => c.getHex())).toContain(0x0000ff);
  });

  it('leaves on its bone what the body cannot draw', () => {
    const figure = createRiggedFigure(template, claude);
    const textured = box(standard({ map: new THREE.Texture() }));
    const glass = box(standard({ transparent: true }));
    const basic = box(new THREE.MeshBasicMaterial());
    const hidden = box(standard());
    hidden.visible = false;
    const looks = figure.absorb(() => figure.head.add(textured, glass, basic, hidden));
    for (const mesh of [textured, glass, basic, hidden]) {
      expect(mesh.parent).not.toBeNull();
      expect(looks.has(mesh.material)).toBe(false);
    }
  });

  it('keeps its own parts painted as before', () => {
    const figure = createRiggedFigure(template, claude);
    figure.absorb(() => figure.head.add(box(standard({ color: 0x00ff00 }))));
    expect(figure.look('paint').color.getHex()).toBe(claude.color);
    figure.look('paint').color.setHex(0x123456);
    const shader = { vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader, uniforms: {} };
    bodyOf(figure).material.onBeforeCompile(shader);
    expect(shader.uniforms.roleColor.value.map((c) => c.getHex())).toContain(0x123456);
  });

  it('frees the geometry it made of its own when it leaves, never the template one', () => {
    const shared = bodyOf(createRiggedFigure(template, claude)).geometry;
    const figure = createRiggedFigure(template, claude);
    figure.absorb(() => figure.head.add(box(standard())));
    const own = bodyOf(figure).geometry;
    expect(own).not.toBe(shared);
    const disposed = new Set();
    for (const thing of [own, shared]) thing.addEventListener('dispose', () => disposed.add(thing));
    figure.dispose();
    expect(disposed).toEqual(new Set([own]));
  });
});
