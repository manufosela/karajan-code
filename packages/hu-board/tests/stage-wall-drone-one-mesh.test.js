// KJC-TSK-1975 (ADR 0081): a wall drone draws what never moves (its Karajan head, trim ring, gripper,
// spokes and guards) as one mesh coloured by role, through role-merge.js, and keeps its four blades apart
// so they spin. Its shell is clearcoated, so each role reads its clearcoat too: the drone looks the same.
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from '../public/stage/three-stage.min.js';

const DRONE = '../public/stage/wall-drone-mesh.js';
const ROLES = '../public/stage/role-merge.js';
const MERGE = '../public/stage/merge-static.js';

/** The drone as built, merged or with both merges turned into no-ops (the drone before any merge). */
const build = async (merged) => {
  vi.resetModules();
  if (merged) {
    vi.doUnmock(ROLES);
    vi.doUnmock(MERGE);
  } else {
    vi.doMock(ROLES, () => ({ mergeByRole: () => 0 }));
    vi.doMock(MERGE, async (original) => ({ ...(await original()), mergeByMaterial: () => 0 }));
  }
  const { createWallDrone } = await import(DRONE);
  const drone = createWallDrone(new THREE.Group(), { pad: false });
  drone.group.updateMatrixWorld(true);
  return drone;
};
const meshesOf = (root) => {
  const found = [];
  root.traverse((o) => { if (o.isMesh) found.push(o); });
  return found;
};
/** The uniforms the merged material gives three's physical shader. */
const uniformsOf = (material) => {
  const shader = { vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader, uniforms: {} };
  material.onBeforeCompile(shader);
  return shader.uniforms;
};
const rows = (array, size) => Array.from({ length: array.length / size }, (_, i) => Array.from(array.slice(i * size, i * size + size), (v) => Math.fround(v).toFixed(4)).join(','));
const asRow = (values) => values.map((v) => Math.fround(v).toFixed(4)).join(',');

afterEach(() => {
  vi.doUnmock(ROLES);
  vi.doUnmock(MERGE);
});

describe('a wall drone drawn as one mesh by role', () => {
  it('draws five meshes: its four blades and one with everything that never moves', async () => {
    const before = await build(false);
    const after = await build(true);
    expect(meshesOf(before.group).length).toBeGreaterThan(20);
    expect(meshesOf(after.group)).toHaveLength(5);
    after.show({ x: 0, y: 2, z: 0, carrying: null, docked: false }, 300);
    expect(meshesOf(after.group).filter((m) => Math.abs(m.rotation.y - 10) < 1e-9)).toHaveLength(4);
  });

  it('keeps the clearcoat: the fixed mesh is a physical material with its clearcoat on', async () => {
    const fixed = meshesOf((await build(true)).group).filter((m) => m.geometry.attributes.role);
    expect(fixed).toHaveLength(1);
    expect(fixed[0].material.type).toBe('MeshPhysicalMaterial');
    expect(fixed[0].material.clearcoat).toBeGreaterThan(0);
  });

  it('gives every role the colour, emissive, roughness, metalness and clearcoat of its own material', async () => {
    const drone = (await build(false)).group;
    const parts = meshesOf(drone).filter((m) => m.parent !== drone);
    const materials = [...new Set(parts.map((m) => m.material))];
    const [fixed] = meshesOf((await build(true)).group).filter((m) => m.geometry.attributes.role);
    const uniforms = uniformsOf(fixed.material);
    const surface = materials.map((m) => asRow([m.roughness, m.metalness, m.clearcoat ?? 0, m.clearcoatRoughness ?? 0]));
    expect(rows(uniforms.roleSurface.value, 4).toSorted()).toEqual(surface.toSorted());
    expect(uniforms.roleColor.value.map((c) => c.getHex()).toSorted()).toEqual(materials.map((m) => m.color.getHex()).toSorted());
    const emissive = materials.map((m) => asRow(m.emissive.clone().multiplyScalar(m.emissiveIntensity).toArray()));
    expect(rows(uniforms.roleEmissive.value, 3).toSorted()).toEqual(emissive.toSorted());
  });
});
