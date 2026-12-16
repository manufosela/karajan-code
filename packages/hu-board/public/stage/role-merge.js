// KJC-TSK-1970 (ADR 0081): the fixed parts of a group drawn as one mesh per shadow setting, each vertex
// coloured by its role (its original material), which the merged material reads as it draws.
import * as THREE from 'three';
import { concatenate, foldable, placed, textured } from './merge-static.js';
import { patchRoleShader } from './role-shader.js';

/** The uniforms of `materials`, read when three draws: changing a material changes what is drawn. */
function roleUniforms(materials) {
  const emissive = new Float32Array(materials.length * 3);
  const surface = new Float32Array(materials.length * 4);
  const lit = new THREE.Color();
  return {
    roleColor: { value: materials.map((m) => m.color) },
    roleEmissive: {
      get value() {
        materials.forEach((m, i) => lit.copy(m.emissive).multiplyScalar(m.emissiveIntensity).toArray(emissive, i * 3));
        return emissive;
      },
    },
    roleSurface: {
      get value() {
        materials.forEach((m, i) => surface.set([m.roughness, m.metalness, m.clearcoat ?? 0, m.clearcoatRoughness ?? 0], i * 4));
        return surface;
      },
    },
  };
}

/** True for an opaque, untextured physical material whose only physical extra is clearcoat. */
const clearcoated = (m) => m.type === 'MeshPhysicalMaterial' && !m.transparent && !m.vertexColors && !textured(m)
  && [m.transmission, m.sheen, m.iridescence, m.anisotropy, m.dispersion].every((extra) => extra === 0)
  && m.ior === 1.5 && m.specularIntensity === 1 && m.specularColor.getHex() === 0xffffff;

/** The render state a part shares with the merged material to join it; a part drawn any other way stays apart. */
const DRAW_STATE = ['side', 'wireframe', 'flatShading', 'alphaTest', 'blending', 'depthTest', 'depthWrite', 'polygonOffset'];

/**
 * A fresh material holds three's default render state, the one the merged material draws with. Read from it, not
 * named: the film's copy of three, which the landing runs this module with, exports neither FrontSide nor
 * NormalBlending (ADR 0082).
 */
const DEFAULT_DRAW = new THREE.MeshStandardMaterial();

/** True when `m` draws with the merged material's render state: standard and physical parts alike. */
const drawsByDefault = (m) => DRAW_STATE.every((key) => m[key] === DEFAULT_DRAW[key]);

/** A part the role shader draws as its own material would: plain standard or clearcoated, at the default render state. */
const roleDrawable = (m) => (foldable(m, []) || clearcoated(m)) && drawsByDefault(m);

/** Physical only when a part is, so three compiles the clearcoat path; standard parts read clearcoat 0. */
function roleMaterial(materials) {
  const physical = materials.some((m) => m.isMeshPhysicalMaterial);
  const material = physical ? new THREE.MeshPhysicalMaterial({ clearcoat: 1 }) : new THREE.MeshStandardMaterial();
  const uniforms = roleUniforms(materials);
  material.onBeforeCompile = (shader) => patchRoleShader(shader, uniforms, { roles: materials });
  material.customProgramCacheKey = () => `kj-stage-role-merge-${physical ? 'physical-' : ''}${materials.length}`;
  return material;
}

/** The meshes under `parts` that the role shader can draw, grouped by shadow flags. */
function groupByShadows(parts) {
  const groups = new Map();
  for (const part of parts) {
    part.traverse((o) => {
      if (!o.isMesh || !roleDrawable(o.material) || !o.geometry.attributes.normal) return;
      const key = `${o.castShadow}|${o.receiveShadow}`;
      groups.set(key, [...(groups.get(key) ?? []), o]);
    });
  }
  return groups;
}

/** The mesh's geometry in the root's frame, with its `role` and no uv (nothing here is textured). */
function roleGeometry(mesh, inverse, role) {
  const geometry = placed(mesh, inverse.clone().multiply(mesh.matrixWorld));
  geometry.deleteAttribute('uv');
  geometry.setAttribute('role', new THREE.BufferAttribute(new Float32Array(geometry.attributes.position.count).fill(role), 1));
  return geometry;
}

/** concatenate() carries position and normal; the roles are appended here, in the same order. */
function mergeGeometries(geometries) {
  const merged = concatenate(geometries);
  const roles = geometries.flatMap((g) => Array.from(g.attributes.role.array));
  merged.setAttribute('role', new THREE.BufferAttribute(new Float32Array(roles), 1));
  return merged;
}

/** Merges one shadow group into a single mesh under `root`; returns the draw calls saved. */
function mergeGroup(root, meshes, inverse) {
  if (meshes.length < 2) return 0;
  const materials = [...new Set(meshes.map((m) => m.material))];
  const geometries = meshes.map((m) => roleGeometry(m, inverse, materials.indexOf(m.material)));
  const merged = new THREE.Mesh(mergeGeometries(geometries), roleMaterial(materials));
  merged.castShadow = meshes[0].castShadow;
  merged.receiveShadow = meshes[0].receiveShadow;
  root.add(merged);
  for (const m of meshes) { m.removeFromParent(); m.geometry.dispose(); }
  for (const g of geometries) g.dispose();
  return meshes.length - 1;
}

/**
 * Merges the plain opaque standard or clearcoated meshes under `parts` (subtrees of `root`, fixed relative to it),
 * drawn with three's default render state, into one mesh per shadow setting under `root`; the rest stays.
 * Returns the draw calls saved.
 */
export function mergeByRole(root, parts) {
  root.updateMatrixWorld(true);
  const inverse = root.matrixWorld.clone().invert();
  let saved = 0;
  for (const meshes of groupByShadows(parts).values()) saved += mergeGroup(root, meshes, inverse);
  return saved;
}
