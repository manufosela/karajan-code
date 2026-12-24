// KJC-TSK-1938 (ADR 0081 phase 2), the card's draw-call criterion: a rigged robot draws in 3 calls or fewer
// (its body, its baton, its shadow), not one per material. The template's seven skinned meshes become one
// when it loads, each vertex tagged with its part's role; one material per robot reads each role's look
// (colour, roughness, metalness, clearcoat, emissive) from per-robot uniforms, so every robot keeps its own
// colours and glow and the stage repaints one part as it did (the plumber's grey shell).
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

import { createRiggedRobot, parseRiggedRobot, patchRoleShader } from '../public/stage/board-only/rigged-robot.js';
import { createRobot } from '../public/stage/cast/robot.js';
import { createPlumber } from '../public/stage/plumber.js';
import { PLUMBER } from '../public/stage/plumber-look.js';
import { useRobotMaker } from '../public/stage/robot-maker.js';
import * as THREE from '../public/stage/three-stage.min.js';

const conductor = { accent: 0x34e07f, bow: 0xeef1f6, name: 'Karajan Code' };
const rag = { accent: 0xf0b429, name: 'kaRAGan' };

const context = () => new Proxy({}, { get: (target, key) => target[key] ?? (() => ({ addColorStop() {} })) });
beforeEach(() => vi.stubGlobal('document', { createElement: () => ({ getContext: context }) }));
afterEach(() => vi.unstubAllGlobals());

const glb = () => {
  const bytes = readFileSync(new URL('../public/stage/board-only/robot.glb', import.meta.url));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
};
const meshesOf = (root) => {
  const all = [];
  root.traverse((o) => { if (o.isMesh) all.push(o); });
  return all;
};

let template;
let authored; // the glb as Blender wrote it: one skinned mesh per role, the looks to keep
beforeAll(async () => {
  template = await parseRiggedRobot(glb());
  authored = new Map(meshesOf((await new THREE.GLTFLoader().parseAsync(glb(), '')).scene).map((m) => [m.material.name, m]));
});

describe('a rigged robot in one mesh', () => {
  it('draws its body, its baton and its shadow: 3 calls', () => {
    const robot = createRiggedRobot(template, conductor);
    const meshes = meshesOf(robot.root);
    expect(meshes.filter((m) => m.isSkinnedMesh)).toHaveLength(1);
    expect(meshes).toHaveLength(3);
  });

  it('keeps every triangle Blender wrote, still posed by the same bones', () => {
    const [body] = meshesOf(createRiggedRobot(template, conductor).root).filter((m) => m.isSkinnedMesh);
    const triangles = (g) => (g.index ? Math.min(g.index.count - g.drawRange.start, g.drawRange.count) : g.attributes.position.count) / 3;
    const written = [...authored.values()].reduce((sum, m) => sum + triangles(m.geometry), 0);
    expect(triangles(body.geometry)).toBe(written);
    expect(body.skeleton.bones.map((b) => b.name)).toEqual(expect.arrayContaining(['hover', 'head', 'eyes', 'armRHand']));
    expect(body.geometry.attributes.role.count).toBe(body.geometry.attributes.position.count);
  });

  it("wears each part's look as Blender wrote it", () => {
    const robot = createRiggedRobot(template, conductor);
    for (const role of ['white', 'grey', 'frame', 'visor']) {
      const look = robot.look(role);
      const made = authored.get(role).material;
      expect(look.color.getHex(), role).toBe(made.color.getHex());
      for (const key of ['roughness', 'metalness', 'clearcoat', 'clearcoatRoughness']) expect(look[key], `${role} ${key}`).toBeCloseTo(made[key]);
    }
  });

  it("wears its own accent, bow and glow, never another robot's", () => {
    const a = createRiggedRobot(template, conductor);
    const b = createRiggedRobot(template, rag);
    expect(a.look('accent').color.getHex()).toBe(conductor.accent);
    expect(b.look('accent').color.getHex()).toBe(rag.accent);
    expect(a.look('bow').color.getHex()).toBe(conductor.bow);
    expect(b.look('bow').color.getHex()).toBe(rag.accent);
    b.look('white').color.setHex(0x123456);
    expect(a.look('white').color.getHex()).not.toBe(0x123456);
  });

  it('glows as the cast robot does', () => {
    const robot = createRiggedRobot(template, conductor);
    expect(robot.look('glow').emissiveIntensity).toBeCloseTo(2.4);
    robot.setGlow(0.5);
    expect(robot.look('glow').emissiveIntensity).toBeCloseTo(1.2);
    expect(robot.look('glow').color.getHex()).not.toBe(0);
    robot.setGlow(0);
    expect(robot.look('glow').emissiveIntensity).toBe(0);
  });

  it("is a plumber in the plumber's grey", () => {
    useRobotMaker((look) => createRiggedRobot(template, look));
    try {
      expect(createPlumber().look('white').color.getHex()).toBe(PLUMBER.body);
    } finally {
      useRobotMaker(createRobot);
    }
  });

  it('frees its one material when it leaves, never the shared body geometry', () => {
    const robot = createRiggedRobot(template, conductor);
    const [body] = meshesOf(robot.root).filter((m) => m.isSkinnedMesh);
    const disposed = new Set();
    for (const thing of [body.material, body.geometry]) thing.addEventListener('dispose', () => disposed.add(thing));
    robot.dispose();
    expect(disposed).toEqual(new Set([body.material]));
  });
});

/** The glb with `move(node, index)` applied to each node that holds a mesh, its JSON chunk rebuilt. */
const withMeshNodes = (move) => {
  const bytes = new Uint8Array(glb());
  const view = new DataView(bytes.buffer);
  const jsonLength = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)));
  json.nodes.filter((node) => 'mesh' in node).forEach(move);
  let text = JSON.stringify(json);
  text += ' '.repeat((4 - (text.length % 4)) % 4);
  const chunk = new TextEncoder().encode(text);
  const rest = bytes.subarray(20 + jsonLength);
  const out = new Uint8Array(20 + chunk.length + rest.length);
  out.set(bytes.subarray(0, 20));
  out.set(chunk, 20);
  out.set(rest, 20 + chunk.length);
  const outView = new DataView(out.buffer);
  outView.setUint32(8, out.length, true);
  outView.setUint32(12, chunk.length, true);
  return out.buffer;
};

describe('the template itself', () => {
  it("draws each part in Blender's look, read by role (codex on the review: not a plain default material)", () => {
    const [body] = meshesOf(template).filter((m) => m.isSkinnedMesh);
    const shader = { vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader, uniforms: {} };
    body.material.onBeforeCompile(shader);
    const colors = shader.uniforms.roleColor.value.map((c) => c.getHex());
    expect(new Set(colors).size).toBeGreaterThan(3);
    for (const role of ['white', 'grey', 'frame', 'visor']) expect(colors, role).toContain(authored.get(role).material.color.getHex());
  });
});

describe('merging the parts where Blender placed them', () => {
  it('keeps the place the parts share', async () => {
    const moved = await parseRiggedRobot(withMeshNodes((node) => { node.translation = [0, 0.5, 0]; }));
    const [body] = meshesOf(moved).filter((m) => m.isSkinnedMesh);
    expect(body.position.y).toBeCloseTo(0.5);
  });

  it('keeps the turn and the size the parts share', async () => {
    const quarter = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
    const turned = await parseRiggedRobot(withMeshNodes((node) => { node.rotation = quarter; node.scale = [2, 2, 2]; }));
    const [body] = meshesOf(turned).filter((m) => m.isSkinnedMesh);
    expect(body.quaternion.angleTo(new THREE.Quaternion(...quarter))).toBeCloseTo(0);
    expect(body.scale.toArray()).toEqual([2, 2, 2]);
  });

  it('refuses parts placed apart, which one mesh cannot keep', async () => {
    const apart = withMeshNodes((node, i) => { if (i === 0) node.translation = [0, 0.5, 0]; });
    await expect(parseRiggedRobot(apart)).rejects.toThrow(/kj stage/);
  });
});

describe('the role shader', () => {
  it("patches three's own physical shader, every place it relies on", () => {
    const shader = { vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader, uniforms: {} };
    patchRoleShader(shader, {});
    expect(shader.vertexShader).toMatch(/\brole\b/);
    expect(shader.fragmentShader).toMatch(/\brole/i);
    expect(shader.fragmentShader).not.toBe(THREE.ShaderLib.physical.fragmentShader);
  });

  it('fails loudly when three moved a line it relies on, instead of drawing every part alike', () => {
    const shader = { vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: 'void main() {}', uniforms: {} };
    expect(() => patchRoleShader(shader, {})).toThrow(/kj stage/);
  });
});
