// KJC-TSK-1970 (ADR 0081): the fixed parts of a group drawn as one mesh per shadow setting, each vertex
// coloured by its role (its original material). The merged mesh reads colour, emissive, roughness and
// metalness from the original materials as it draws, so the code that dims a workshop or lights a bulb
// by changing those materials keeps working untouched. A workshop goes from 10 meshes to 4.
import { describe, expect, it } from 'vitest';
import * as THREE from '../public/stage/three-stage.min.js';

import { mergeByRole } from '../public/stage/role-merge.js';
import { createHall } from '../public/stage/hall.js';

const standard = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, ...extra });
const mesh = (geometry, material, [x, y, z], flags = {}) => {
  const m = new THREE.Mesh(geometry, material);
  m.position.set(x, y, z);
  Object.assign(m, flags);
  return m;
};
const meshesOf = (root) => {
  const out = [];
  root.traverseVisible((o) => { if (o.isMesh) out.push(o); });
  return out;
};
const triangles = (meshes) => meshes.reduce((n, m) => n + (m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count) / 3, 0);
const worldBox = (root) => new THREE.Box3().setFromObject(root);
const physical = () => ({ vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader, uniforms: {} });
/** The uniforms the merged material gives its shader. */
const uniformsOf = (material) => {
  const shader = physical();
  material.onBeforeCompile(shader);
  return shader.uniforms;
};

function threeParts() {
  const root = new THREE.Group();
  const a = standard(0x243244, { roughness: 0.85, metalness: 0.1 });
  const b = standard(0x5a4a3a, { roughness: 0.85, metalness: 0.1 });
  const c = standard(0x2a3442, { roughness: 0.5 });
  const inner = new THREE.Group();
  inner.position.set(1, 0, 0);
  inner.scale.setScalar(0.5);
  inner.add(mesh(new THREE.SphereGeometry(0.2, 8, 6), c, [0, 1, 0]));
  root.add(mesh(new THREE.BoxGeometry(2, 0.04, 1), a, [0, 0.02, 0]), mesh(new THREE.CylinderGeometry(0.1, 0.1, 1, 8), b, [-1, 0.5, 0]), inner);
  return { root, materials: [a, b, c] };
}

describe('mergeByRole', () => {
  it('draws the parts as one mesh, same triangles in the same place, each vertex with its part\'s role', () => {
    const { root, materials } = threeParts();
    const before = { tris: triangles(meshesOf(root)), box: worldBox(root) };
    const saved = mergeByRole(root, [...root.children]);
    const [merged, ...rest] = meshesOf(root);
    expect(rest).toHaveLength(0);
    expect(saved).toBe(2);
    expect(triangles([merged])).toBe(before.tris);
    expect(worldBox(root).min.distanceTo(before.box.min)).toBeLessThan(1e-6);
    expect(worldBox(root).max.distanceTo(before.box.max)).toBeLessThan(1e-6);
    expect(new Set(merged.geometry.attributes.role.array)).toEqual(new Set([0, 1, 2]));
    expect(uniformsOf(merged.material).roleColor.value).toHaveLength(materials.length);
  });

  it('keeps reading the original materials: dimming a colour or lighting a bulb changes what it draws', () => {
    const { root, materials: [pad, , bulb] } = threeParts();
    mergeByRole(root, [...root.children]);
    const [merged] = meshesOf(root);
    const uniforms = uniformsOf(merged.material);
    const roleOf = (m) => uniforms.roleColor.value.indexOf(m.color);
    pad.color.setHex(0x161d27);
    expect(uniforms.roleColor.value[roleOf(pad)].getHex()).toBe(0x161d27);
    bulb.emissive.setHex(0x2aff5a);
    bulb.emissiveIntensity = 0.5;
    const i = roleOf(bulb) * 3;
    const lit = new THREE.Color(0x2aff5a).multiplyScalar(0.5);
    expect([...uniforms.roleEmissive.value.slice(i, i + 3)].map((v) => Math.round(v * 1000))).toEqual(lit.toArray().map((v) => Math.round(v * 1000)));
    bulb.roughness = 0.25;
    expect(uniforms.roleSurface.value[roleOf(bulb) * 4]).toBeCloseTo(0.25);
  });

  it('keeps one mesh per shadow setting, each with its own flags', () => {
    const root = new THREE.Group();
    root.add(mesh(new THREE.BoxGeometry(1, 0.1, 1), standard(0x111111), [0, 0, 0], { receiveShadow: true }),
      mesh(new THREE.BoxGeometry(0.2, 1, 0.2), standard(0x222222), [0, 0.5, 0], { castShadow: true }),
      mesh(new THREE.BoxGeometry(0.2, 1, 0.2), standard(0x333333), [0.5, 0.5, 0], { castShadow: true }),
      mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), standard(0x444444), [1, 1, 0]));
    mergeByRole(root, [...root.children]);
    const flags = meshesOf(root).map((m) => `${m.castShadow}/${m.receiveShadow}`).toSorted();
    expect(flags).toEqual(['false/false', 'false/true', 'true/false']);
  });

  it('leaves alone what it cannot draw (textured, see-through, not standard) and what it is not given', () => {
    const root = new THREE.Group();
    const keep = [
      mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: new THREE.Texture() }), [0, 0, 0]),
      mesh(new THREE.BoxGeometry(1, 1, 1), standard(0x111111, { transparent: true, opacity: 0.5 }), [0, 0, 0]),
      mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0xff0000 }), [0, 0, 0]),
    ];
    const moving = mesh(new THREE.BoxGeometry(1, 1, 1), standard(0x222222), [3, 0, 0]);
    root.add(...keep, moving, mesh(new THREE.BoxGeometry(1, 1, 1), standard(0x333333), [0, 2, 0]), mesh(new THREE.BoxGeometry(1, 1, 1), standard(0x444444), [0, 4, 0]));
    mergeByRole(root, root.children.filter((o) => o !== moving));
    const now = meshesOf(root);
    for (const m of [...keep, moving]) expect(now).toContain(m);
    expect(now).toHaveLength(keep.length + 2);
  });

  it('compiles one program per number of roles', () => {
    const one = threeParts();
    const two = threeParts();
    two.root.add(mesh(new THREE.BoxGeometry(1, 1, 1), standard(0x999999), [5, 0, 0]));
    mergeByRole(one.root, [...one.root.children]);
    mergeByRole(two.root, [...two.root.children]);
    const key = (root) => meshesOf(root)[0].material.customProgramCacheKey();
    expect(key(one.root)).not.toBe(key(two.root));
  });
});

describe("a workshop's fixed parts", () => {
  // The nameplate paints on a canvas: a stand-in that only takes the calls.
  globalThis.document ??= {
    createElement: () => ({ width: 0, height: 0, getContext: () => new Proxy({ measureText: () => ({ width: 0 }) }, { get: (t, k) => t[k] ?? (() => {}), set: () => true }) }),
  };

  it('draw as four meshes: the pad, the desks, the rest of its fixed parts and the nameplate', () => {
    const scene = new THREE.Scene();
    createHall(scene, ['main']);
    const shop = scene.children.find((o) => meshesOf(o).some((m) => m.material.map));
    expect(meshesOf(shop)).toHaveLength(4);
  });
});
