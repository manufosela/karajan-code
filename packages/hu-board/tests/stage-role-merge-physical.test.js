// KJC-TSK-1975 (ADR 0081): mergeByRole also takes clearcoated physical materials, the robots' and drones'
// shell. When one is among the parts, the merged mesh is physical with its clearcoat on, and each role
// reads its own clearcoat (0 for a standard one). Standard-only merges stay standard, as before; a physical
// material with anything else physical (transmission, sheen, iridescence) is left apart.
import { describe, expect, it } from 'vitest';
import * as THREE from '../public/stage/three-stage.min.js';

import { mergeByRole } from '../public/stage/role-merge.js';

const box = (material, x) => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), material);
  mesh.position.x = x;
  return mesh;
};
const merge = (...materials) => {
  const root = new THREE.Group();
  root.add(...materials.map((m, i) => box(m, i)));
  mergeByRole(root, [...root.children]);
  return root;
};
const uniformsOf = (material) => {
  const shader = { vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader, uniforms: {} };
  material.onBeforeCompile(shader);
  return shader.uniforms;
};
const surfaceRows = (uniforms) => {
  const value = Array.from(uniforms.roleSurface.value, (v) => Math.fround(v).toFixed(4));
  return Array.from({ length: value.length / 4 }, (_, i) => value.slice(i * 4, i * 4 + 4).join(','));
};
const row = (...values) => values.map((v) => Math.fround(v).toFixed(4)).join(',');
const coat = (extra = {}) => new THREE.MeshPhysicalMaterial({ color: 0xeef1f6, roughness: 0.3, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.15, ...extra });
const plain = () => new THREE.MeshStandardMaterial({ color: 0x2a3038, roughness: 0.5 });

describe('mergeByRole with clearcoated physical materials', () => {
  it('merges a physical and a standard part into one physical mesh with its clearcoat on', () => {
    const root = merge(coat(), plain());
    expect(root.children).toHaveLength(1);
    expect(root.children[0].material.type).toBe('MeshPhysicalMaterial');
    expect(root.children[0].material.clearcoat).toBeGreaterThan(0);
  });

  it('gives each role its own clearcoat, 0 for the standard one, read as three draws', () => {
    const shell = coat();
    const root = merge(shell, plain());
    const uniforms = uniformsOf(root.children[0].material);
    expect(surfaceRows(uniforms)).toEqual([row(0.3, 0, 1, 0.15), row(0.5, 0, 0, 0)]);
    shell.clearcoat = 0.5;
    expect(surfaceRows(uniforms)[0]).toBe(row(0.3, 0, 0.5, 0.15));
  });

  it('keeps a standard-only merge standard, as before', () => {
    const root = merge(plain(), new THREE.MeshStandardMaterial({ color: 0x151a20, roughness: 0.8 }));
    expect(root.children).toHaveLength(1);
    expect(root.children[0].material.type).toBe('MeshStandardMaterial');
  });

  it.each([
    ['transmission', { transmission: 0.5 }],
    ['sheen', { sheen: 1 }],
    ['iridescence', { iridescence: 1 }],
  ])('leaves a physical material with %s apart', (_, extra) => {
    const odd = coat(extra);
    const root = merge(odd, plain(), plain());
    expect(root.children).toHaveLength(2);
    expect(root.children.filter((m) => m.material === odd)).toHaveLength(1);
  });
});
