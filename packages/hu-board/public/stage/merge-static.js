// KJC-TSK-1935 (the maintainer, 2026-12-14, ADR 0081 phase 1): the meshes of a part that never move
// inside it are drawn as one mesh per material (and shadow flags), not one per box. The material
// object is kept, so dimming and fading the part still work.
import * as THREE from 'three';

const NAMES = ['position', 'normal', 'uv'];

/** The geometry of `mesh` in the frame of the root: a copy, indexed, with its matrix applied. */
function placed(mesh, relative) {
  const geometry = mesh.geometry.clone().applyMatrix4(relative);
  if (!geometry.index) {
    const count = geometry.attributes.position.count;
    geometry.setIndex(Array.from({ length: count }, (_, i) => i));
  }
  return geometry;
}

const sameAttributes = (geometries) => geometries.every((g) => NAMES.every((n) => Boolean(g.attributes[n]) === Boolean(geometries[0].attributes[n])));

/** One geometry out of several: attributes appended, indices offset. */
export function concatenate(geometries) {
  const merged = new THREE.BufferGeometry();
  for (const name of NAMES) {
    const first = geometries[0].attributes[name];
    if (!first) continue;
    const array = new Float32Array(geometries.reduce((n, g) => n + g.attributes[name].array.length, 0));
    let at = 0;
    for (const g of geometries) { array.set(g.attributes[name].array, at); at += g.attributes[name].array.length; }
    merged.setAttribute(name, new THREE.BufferAttribute(array, first.itemSize));
  }
  const indices = [];
  let offset = 0;
  for (const g of geometries) {
    for (const i of g.index.array) indices.push(i + offset);
    offset += g.attributes.position.count;
  }
  merged.setIndex(indices);
  return merged;
}

/** The meshes under `root` (not multi-material) grouped by material, then by shadow flags. */
function groupMeshes(root) {
  const groups = new Map();
  root.traverse((o) => {
    if (!o.isMesh || Array.isArray(o.material)) return;
    const key = `${o.castShadow}|${o.receiveShadow}`;
    const byMaterial = groups.get(o.material) ?? new Map();
    byMaterial.set(key, [...(byMaterial.get(key) ?? []), o]);
    groups.set(o.material, byMaterial);
  });
  return groups;
}

/** Merges one group of meshes into a single mesh under `root`; returns the draw calls saved, 0 when left alone. */
function mergeGroup(root, material, meshes, inverse) {
  if (meshes.length < 2) return 0;
  const parts = meshes.map((m) => placed(m, inverse.clone().multiply(m.matrixWorld)));
  let saved = 0;
  if (sameAttributes(parts)) {
    const merged = new THREE.Mesh(concatenate(parts), material);
    merged.castShadow = meshes[0].castShadow;
    merged.receiveShadow = meshes[0].receiveShadow;
    root.add(merged);
    for (const m of meshes) { m.parent.remove(m); m.geometry.dispose(); }
    saved = meshes.length - 1;
  }
  for (const g of parts) g.dispose();
  return saved;
}

/** Merges the meshes under `root` that share a material and shadow flags; returns the draw calls saved. */
export function mergeByMaterial(root) {
  root.updateMatrixWorld(true);
  const inverse = root.matrixWorld.clone().invert();
  let saved = 0;
  for (const [material, byFlags] of groupMeshes(root)) {
    for (const meshes of byFlags.values()) saved += mergeGroup(root, material, meshes, inverse);
  }
  return saved;
}

/**
 * Runs `build` and merges, anchor by anchor, what it added to each: the new children move into one group
 * on that anchor, merged by material, so they still follow it. What an anchor held before is left alone.
 * Returns what `build` returns.
 */
export function mergeAdditions(anchors, build) {
  const before = anchors.map((anchor) => new Set(anchor.children));
  const result = build();
  anchors.forEach((anchor, i) => {
    const added = anchor.children.filter((child) => !before[i].has(child));
    if (added.length === 0) return;
    const group = new THREE.Group();
    group.add(...added);
    anchor.add(group);
    mergeByMaterial(group);
  });
  return result;
}
