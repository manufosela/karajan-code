// KJC-TSK-1938 (ADR 0081 phase 2, ADR 0082): the pilot robot built by bpy, a rigged glb. It must draw
// the cast's robot (the same triangles, in the same place, with the same looks) as one skinned mesh
// per material, carried by bones the stage poses as it poses the cast's groups today: at rest, every bone
// stands unrotated and unscaled, so `rotation.z = spread` on a bone means what it means on the group.
import { describe, expect, it, beforeAll } from 'vitest';
import { readFileSync, statSync } from 'node:fs';

import { createKarajanRobot } from '../assets/robot/karajan-robot.mjs';
import { robotParts } from '../scripts/robot-parts.mjs';
import { parseRiggedRobot } from '../public/stage/board-only/rigged-robot.js';
// The same module the stage's bare `three` resolves to (vitest.config.js aliases it).
import * as THREE from '../public/stage/three-stage.min.js';

const GLB = new URL('../public/stage/board-only/robot.glb', import.meta.url);
const look = { accent: 0x34e07f, bow: 0xeef1f6, name: 'Karajan Code' };
const expected = robotParts(createKarajanRobot(look));

let scene;
beforeAll(async () => {
  const bytes = readFileSync(GLB);
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  scene = (await new THREE.GLTFLoader().parseAsync(buffer, '')).scene;
  scene.updateMatrixWorld(true);
});

const found = (test) => {
  const all = [];
  scene.traverse((o) => { if (test(o)) all.push(o); });
  return all;
};

describe('the pilot robot glb', () => {
  it('has the bones of robotParts, each under its parent, at its rest place, unrotated and unscaled', () => {
    for (const { name, parent, position } of expected.bones) {
      const bone = scene.getObjectByName(name);
      expect(bone?.isBone, name).toBe(true);
      expect(bone.parent.isBone ? bone.parent.name : null, name).toBe(parent);
      bone.position.toArray().forEach((v, i) => expect(v, `${name} ${i}`).toBeCloseTo(position[i], 4));
      expect(bone.quaternion.angleTo(new THREE.Quaternion()), name).toBeCloseTo(0, 4);
      expect(bone.scale.toArray()).toEqual([1, 1, 1].map((v) => expect.closeTo(v, 4)));
    }
  });

  it('is one skinned mesh per material, with all the triangles of the cast robot', () => {
    const skinned = found((o) => o.isSkinnedMesh);
    expect(skinned.map((m) => m.material.name).toSorted()).toEqual(Object.keys(expected.materials).toSorted());
    const triangles = (m) => m.geometry.index.count / 3;
    expect(skinned.reduce((n, m) => n + triangles(m), 0)).toBe(expected.parts.reduce((n, p) => n + p.index.length / 3, 0));
    expect(found((o) => o.isMesh && !o.isSkinnedMesh)).toEqual([]);
  });

  it('stands where the cast robot stands', () => {
    const listed = new THREE.Box3();
    for (const p of expected.parts) for (let i = 0; i < p.positions.length; i += 3) listed.expandByPoint(new THREE.Vector3(...p.positions.slice(i, i + 3)));
    const built = new THREE.Box3().setFromObject(scene, true);
    for (const axis of ['x', 'y', 'z']) {
      expect(built.min[axis]).toBeCloseTo(listed.min[axis], 3);
      expect(built.max[axis]).toBeCloseTo(listed.max[axis], 3);
    }
  });

  it('keeps the parsed body above the floor at rest', async () => {
    const bytes = readFileSync(GLB);
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const template = await parseRiggedRobot(buffer);
    template.updateMatrixWorld(true);
    const body = template.getObjectByName('body');
    expect(body?.isSkinnedMesh).toBe(true);
    expect(new THREE.Box3().setFromObject(body, true).min.y).toBeGreaterThan(0);
  });

  it('keeps the looks of the cast: colours, clearcoat and the glow', () => {
    const material = (name) => found((o) => o.isSkinnedMesh && o.material.name === name)[0].material;
    const close = (color, hex) => {
      const want = new THREE.Color(hex);
      for (const c of ['r', 'g', 'b']) expect(color[c]).toBeCloseTo(want[c], 2);
    };
    for (const [name, look] of Object.entries(expected.materials)) {
      const m = material(name);
      close(m.color, look.color);
      expect(m.roughness, name).toBeCloseTo(look.roughness, 2);
      expect(m.metalness, name).toBeCloseTo(look.metalness, 2);
      expect(m.clearcoat ?? 0, name).toBeCloseTo(look.clearcoat ?? 0, 2);
    }
    close(material('glow').emissive, look.accent);
    expect(material('glow').emissiveIntensity).toBeCloseTo(2.4, 2);
  });

  it('is small and built by the build script with a pinned bpy', () => {
    // The mechanically detailed robot must fit in a GLB smaller than 800 kB.
    expect(statSync(GLB).size).toBeLessThan(800_000);
    const script = readFileSync(new URL('../scripts/build-robot.sh', import.meta.url), 'utf8');
    expect(script).toContain('bpy==5.0.1');
    expect(script).toContain('robot-parts.mjs');
    expect(script).toContain('board-only/robot.glb');
  });
});
