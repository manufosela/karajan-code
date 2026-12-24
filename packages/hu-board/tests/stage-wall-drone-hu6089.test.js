import { describe, expect, it } from 'vitest';
import * as THREE from '../public/stage/three-stage.min.js';
import { createWallDrone } from '../public/stage/wall-drone-mesh.js';
import { DRONE_SHAPE } from '../public/stage/wall-drone-shape.js';

const meshes = (root) => {
  const result = [];
  root.traverse((object) => { if (object.isMesh) result.push(object); });
  return result;
};
const triangles = (root) => meshes(root).reduce((sum, mesh) => sum + (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3, 0);
const uniformsOf = (material) => {
  const shader = { vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader, uniforms: {} };
  material.onBeforeCompile(shader);
  return shader.uniforms;
};

describe('the lighter wall drone', () => {
  it.each([undefined, { shell: 0xc3b2a1, trim: 0x42a176 }])('uses at most 6000 triangles including its pad for colours %o', (colours) => {
    const parent = new THREE.Group();
    createWallDrone(parent, colours ? { colours } : {});
    expect(triangles(parent)).toBeLessThanOrEqual(6000);
  });

  it.each([undefined, { shell: 0xc3b2a1, trim: 0x42a176 }])('preserves colours and robot metal finishes for colours %o', (colours) => {
    const drone = createWallDrone(new THREE.Group(), colours ? { colours } : {});
    const fixed = meshes(drone.group).find((mesh) => mesh.geometry.attributes.role);
    const uniforms = uniformsOf(fixed.material);
    const colors = uniforms.roleColor.value.map((color) => color.getHex());
    const surfaces = Array.from({ length: uniforms.roleSurface.value.length / 4 }, (_, i) => Array.from(uniforms.roleSurface.value.slice(i * 4, i * 4 + 4)));
    const palette = colours ?? DRONE_SHAPE.colours;
    expect(colors).toContain(palette.shell);
    expect(colors.filter((color) => color === palette.trim).length).toBeGreaterThanOrEqual(2);
    expect(surfaces.some((surface) => Math.abs(surface[1] - 0.75) < 1e-6)).toBe(true);
    expect(surfaces.some((surface) => Math.abs(surface[1] - 0.6) < 1e-6)).toBe(true);
  });

  it('keeps five drone draw calls and four independently spinning blades', () => {
    const parent = new THREE.Group();
    const drone = createWallDrone(parent);
    expect(meshes(drone.group)).toHaveLength(5);
    expect(meshes(parent)).toHaveLength(7);
    drone.show({ x: 0, y: 2, z: 0, carrying: null, docked: false }, 300);
    const blades = meshes(drone.group).filter((mesh) => Math.abs(mesh.rotation.y - 10) < 1e-9);
    expect(blades).toHaveLength(4);
    drone.show({ x: 0, y: 2, z: 0, carrying: null, docked: false }, 600);
    expect(blades.every((blade) => Math.abs(blade.rotation.y - 20) < 1e-9)).toBe(true);
  });
});
