import { describe, expect, it } from 'vitest';

import { buildBody, FACING } from '../assets/robot/karajan-body.mjs';
import * as THREE from '../public/stage/three-stage.min.js';

const materials = () => Object.fromEntries(
  ['white', 'grey', 'frame', 'visor', 'glow', 'accent', 'bow', 'rubber']
    .map((role) => [role, new THREE.MeshStandardMaterial()]),
);

const verticesOf = (mesh) => {
  const positions = mesh.geometry.attributes.position;
  return Array.from({ length: positions.count }, (_, i) =>
    new THREE.Vector3().fromBufferAttribute(positions, i).applyMatrix4(mesh.matrixWorld),
  );
};

describe('Karajan robot body', () => {
  it('faces its discs forward', () => {
    expect(FACING).toEqual([Math.PI / 2, 0, 0]);
  });

  it('returns only meshes using every body role and no visor', () => {
    const m = materials();
    const body = buildBody(m);
    expect(body.length).toBeGreaterThan(0);
    expect(body.every((part) => part.isMesh)).toBe(true);
    expect(new Set(body.map((part) => part.material))).toEqual(
      new Set([m.white, m.frame, m.glow, m.accent, m.grey, m.bow, m.rubber]),
    );
  });

  it('keeps the material roles in the positions read by robot-parts', () => {
    const m = materials();
    const body = buildBody(m);
    expect([body[0].material, body[5].material, body[6].material, body.at(-2).material, body.at(-1).material])
      .toEqual([m.white, m.accent, m.grey, m.bow, m.rubber]);
  });

  it('fits beneath coats while an accent stands proud of the shell', () => {
    const m = materials();
    const body = buildBody(m);
    const group = new THREE.Group();
    group.add(...body);
    group.updateMatrixWorld(true);
    const inCoat = (v) => v.y >= 0.3 && v.y <= 1.2;
    const radius = (v) => Math.hypot(v.x, v.z);
    const vertices = body.filter((part) => part.material !== m.bow).flatMap(verticesOf).filter(inCoat);
    const shell = body.filter((part) => part.material === m.white).flatMap(verticesOf);
    const accents = body.filter((part) => part.material === m.accent).flatMap(verticesOf).filter(inCoat);
    const standsOut = accents.some((v) => {
      const nearby = shell.filter((s) => Math.abs(s.y - v.y) <= 0.05);
      return nearby.length > 0 && radius(v) > Math.max(...nearby.map(radius));
    });
    expect(vertices.length).toBeGreaterThan(0);
    expect(Math.max(...vertices.map(radius))).toBeLessThanOrEqual(0.865);
    expect(standsOut).toBe(true);
  });
});
