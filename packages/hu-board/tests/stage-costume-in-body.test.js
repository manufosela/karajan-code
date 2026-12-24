// KJC-TSK-1962 (ADR 0081, approach B): a costumed piece on a Blender robot draws its opaque clothes inside the
// robot's skinned body, one draw call, each clothing material a role of its own; only the see-through parts
// (glass, the green eyeshade) and the contact shadow stay apart. Same place, same colours, same trim light.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

import { createRiggedRobot, parseRiggedRobot } from '../public/stage/board-only/rigged-robot.js';
import { createRobot } from '../public/stage/cast/robot.js';
import { dressPiece } from '../public/stage/piece-costume-mesh.js';
import { PIECE_COSTUMES } from '../public/stage/piece-costumes.js';
import { useRobotMaker } from '../public/stage/robot-maker.js';
import * as THREE from '../public/stage/three-stage.min.js';

const conductor = { accent: 0x34e07f, bow: 0xeef1f6, name: 'Karajan Code' };
const TRIM = 0xd8dde3;

const context = () => new Proxy({}, { get: (target, key) => target[key] ?? (() => ({ width: 10, addColorStop() {} })) });
beforeEach(() => vi.stubGlobal('document', { createElement: () => ({ getContext: context }) }));
afterEach(() => {
  vi.unstubAllGlobals();
  useRobotMaker(createRobot);
});

let template;
beforeAll(async () => {
  const bytes = readFileSync(new URL('../public/stage/board-only/robot.glb', import.meta.url));
  template = await parseRiggedRobot(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
});

/** The meshes under `root` that draw: visible, with every ancestor visible. */
const drawn = (root) => {
  const found = [];
  root.traverseVisible((o) => { if (o.isMesh) found.push(o); });
  return found;
};
const bodyOf = (root) => drawn(root).find((m) => m.isSkinnedMesh);
const triangles = (g) => (g.index ? Math.min(g.index.count - g.drawRange.start, g.drawRange.count) : g.attributes.position.count) / 3;
/** The same arms and head on both robots, so held props have moved off their rest place. */
const strike = (robot) => {
  robot.pose('L', 0.8, 0.4);
  robot.pose('R', 1.2, 0.6);
  robot.head.rotation.y = 0.5;
  robot.root.updateMatrixWorld(true);
};
/** World box of a skinned body as its bones place it now. */
const skinnedBox = (body) => {
  body.skeleton.update();
  body.computeBoundingBox();
  return body.boundingBox.clone().applyMatrix4(body.matrixWorld);
};
/** World box of what the fallback draws opaque: its body and every visible opaque mesh. */
const opaqueBox = (root) => {
  const box = skinnedBox(bodyOf(root));
  for (const mesh of drawn(root)) if (!mesh.isSkinnedMesh && !mesh.material.transparent) box.union(new THREE.Box3().setFromObject(mesh, true));
  return box;
};
/** The largest gap between the corners of two boxes, axis by axis. */
const gap = (a, b) => Math.max(...['min', 'max'].flatMap((end) => ['x', 'y', 'z'].map((axis) => Math.abs(a[end][axis] - b[end][axis]))));
/** The role uniforms the body's material compiles with. */
const uniformsOf = (body) => {
  const shader = { vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader, uniforms: {} };
  body.material.onBeforeCompile(shader);
  return shader;
};
/** Dressed on a Blender robot, and on one dressed the old way (no absorb: mergeAdditions), for comparison. */
const pair = (costume) => {
  const robot = createRiggedRobot(template, conductor);
  const plain = createRiggedRobot(template, conductor);
  const trim = dressPiece(robot, costume);
  dressPiece({ ...plain, absorb: undefined }, costume);
  return { robot, plain, trim };
};

describe.each(Object.entries(PIECE_COSTUMES))('the %s costume on a Blender robot', (id, costume) => {
  it('draws its opaque clothes inside the body: apart from it only see-through meshes draw', () => {
    const { robot } = pair(costume);
    const meshes = drawn(robot.root);
    expect(meshes.filter((m) => m.isSkinnedMesh)).toHaveLength(1);
    for (const mesh of meshes.filter((m) => !m.isSkinnedMesh)) expect(mesh.material.transparent, mesh.name).toBe(true);
  });

  it('keeps every opaque triangle, both faces of the two-sided cloth', () => {
    const { robot, plain } = pair(costume);
    const clothes = drawn(plain.root).filter((m) => !m.isSkinnedMesh && !m.material.transparent);
    const expected = triangles(bodyOf(plain.root).geometry)
      + clothes.reduce((n, m) => n + triangles(m.geometry) * (m.material.side === THREE.DoubleSide ? 2 : 1), 0);
    expect(triangles(bodyOf(robot.root).geometry)).toBe(expected);
  });

  it('stands where the old clothes stood, at rest and with arms and head moved (held props follow the hand)', () => {
    const { robot, plain } = pair(costume);
    robot.root.updateMatrixWorld(true);
    plain.root.updateMatrixWorld(true);
    expect(gap(skinnedBox(bodyOf(robot.root)), opaqueBox(plain.root))).toBeLessThan(5e-4);
    strike(robot);
    strike(plain);
    expect(gap(skinnedBox(bodyOf(robot.root)), opaqueBox(plain.root))).toBeLessThan(5e-4);
  });

  it("paints each clothing colour as a role of the body's own, and compiles to a program sized by its roles", () => {
    const { robot, plain } = pair(costume);
    const { uniforms, fragmentShader } = uniformsOf(bodyOf(robot.root));
    const colours = uniforms.roleColor.value.map((c) => c.getHex());
    for (const mesh of drawn(plain.root).filter((m) => !m.isSkinnedMesh && !m.material.transparent)) {
      expect(colours, mesh.name).toContain(mesh.material.color.getHex());
    }
    expect(fragmentShader).toContain(`uniform vec3 roleColor[ ${colours.length} ]`);
    const bare = createRiggedRobot(template, conductor);
    expect(bodyOf(robot.root).material.customProgramCacheKey()).not.toBe(bodyOf(bare.root).material.customProgramCacheKey());
  });

  it('frees the body geometry it made for itself when it leaves, never the one the template shares', () => {
    const { robot } = pair(costume);
    const body = bodyOf(robot.root);
    const own = vi.fn();
    body.geometry.addEventListener('dispose', own);
    const shared = vi.fn();
    bodyOf(template).geometry.addEventListener('dispose', shared);
    robot.dispose();
    expect(own).toHaveBeenCalled();
    expect(shared).not.toHaveBeenCalled();
  });
});

describe('a costumed piece on a Blender robot', () => {
  it('lights its trim inside the body as it lit the trim mesh', async () => {
    useRobotMaker((look) => createRiggedRobot(template, look));
    const { createCostumedPiece } = await import('../public/stage/costumed-piece.js');
    const lit = [];
    for (const [id, costume] of Object.entries(PIECE_COSTUMES)) {
      const piece = createCostumedPiece(id, costume);
      const { uniforms } = uniformsOf(bodyOf(piece.group));
      const surface = uniforms.roleSurface.value;
      const trim = uniforms.roleColor.value.findIndex((c, i) => c.getHex() === TRIM && Math.abs(surface[i * 4 + 1] - 0.6) < 1e-6);
      if (trim < 0) continue;
      const emissive = () => Array.from(uniforms.roleEmissive.value.slice(trim * 3, trim * 3 + 3));
      piece.setLight(0);
      expect(emissive(), id).toEqual([0, 0, 0]);
      piece.setLight(1);
      expect(Math.max(...emissive()), id).toBeGreaterThan(0);
      lit.push(id);
    }
    expect(lit.length).toBeGreaterThan(0);
  });

  it('still dresses the primitive robot as before, trim a material', () => {
    const robot = createRobot(conductor);
    const trim = dressPiece(robot, PIECE_COSTUMES.review);
    expect(trim.isMaterial).toBe(true);
    expect(drawn(robot.root).filter((m) => m.isSkinnedMesh)).toHaveLength(0);
  });
});
