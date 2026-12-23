// KJC-TSK-1944 (ADR 0081 phase 2): the agent figure built by bpy, a rigged glb, as the pilot robot is
// (stage-robot-glb.test.js): the figure's triangles in the same place with the same looks, one skinned
// mesh per material, on bones that rest unrotated and unscaled where the figure's groups stand, so the
// stage poses them as it poses the figure today. Its paint and trim are repainted per agent by the stage.
import { describe, expect, it, beforeAll } from 'vitest';
import { readFileSync, statSync } from 'node:fs';

import { createAgentFigure } from '../public/stage/agent-figure.js';
import { figureParts } from '../scripts/robot-parts.mjs';
import * as THREE from '../public/stage/three-stage.min.js';

const GLB = new URL('../public/stage/board-only/agent-figure.glb', import.meta.url);
const expected = figureParts(createAgentFigure({ color: 0xd97757, name: 'agent' }));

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

describe('the agent figure glb', () => {
  it('has the bones of figureParts, each under its parent, at its rest place, unrotated and unscaled', () => {
    for (const { name, parent, position } of expected.bones) {
      const bone = scene.getObjectByName(name);
      expect(bone?.isBone, name).toBe(true);
      expect(bone.parent.isBone ? bone.parent.name : null, name).toBe(parent);
      bone.position.toArray().forEach((v, i) => expect(v, `${name} ${i}`).toBeCloseTo(position[i], 4));
      expect(bone.quaternion.angleTo(new THREE.Quaternion()), name).toBeCloseTo(0, 4);
    }
  });

  it('is one skinned mesh per material, with all the triangles of the figure', () => {
    const skinned = found((o) => o.isSkinnedMesh);
    expect(skinned.map((m) => m.material.name).toSorted()).toEqual(['dark', 'frame', 'glow', 'led', 'metal', 'paint', 'rubber', 'trim']);
    const triangles = (m) => m.geometry.index.count / 3;
    expect(skinned.reduce((n, m) => n + triangles(m), 0)).toBe(expected.parts.reduce((n, p) => n + p.index.length / 3, 0));
    expect(found((o) => o.isMesh && !o.isSkinnedMesh)).toEqual([]);
  });

  it('stands where the figure stands', () => {
    const listed = new THREE.Box3();
    for (const p of expected.parts) for (let i = 0; i < p.positions.length; i += 3) listed.expandByPoint(new THREE.Vector3(...p.positions.slice(i, i + 3)));
    const built = new THREE.Box3().setFromObject(scene, true);
    for (const axis of ['x', 'y', 'z']) {
      expect(built.min[axis]).toBeCloseTo(listed.min[axis], 3);
      expect(built.max[axis]).toBeCloseTo(listed.max[axis], 3);
    }
  });

  it('keeps the looks of the figure: colours, clearcoat and the lit eyes', () => {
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
    close(material('glow').emissive, 0xf4f8ff);
    expect(material('glow').emissiveIntensity).toBeCloseTo(1.6, 2);
  });

  it('is small and built by the build script with a pinned bpy', () => {
    expect(statSync(GLB).size).toBeLessThan(800_000);
    const script = readFileSync(new URL('../scripts/build-robot.sh', import.meta.url), 'utf8');
    expect(script).toContain('bpy==5.0.1');
    expect(script).toMatch(/robot-parts\.mjs .*figure/);
    expect(script).toContain('board-only/agent-figure.glb');
  });
});
