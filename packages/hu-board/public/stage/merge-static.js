// KJC-TSK-1935 (the maintainer, 2026-12-14, ADR 0081 phase 1): the meshes of a part that never move
// inside it are drawn as one mesh per material (and shadow flags), not one per box. The material
// object is kept, so dimming and fading the part still work.
import * as THREE from 'three';

const NAMES = ['position', 'normal', 'uv'];

/** The geometry of `mesh` in the frame of the root: a copy, indexed, with its matrix applied. */
export function placed(mesh, relative) {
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

/** True when any property of `material` holds a texture (map, normalMap, roughnessMap, envMap...). */
export const textured = (material) => Object.values(material).some((value) => value?.isTexture === true);

/** A fold writes its own vertex colours, so a material that already reads them (colour or alpha) is never folded. */
export const foldable = (m, keep) => !Array.isArray(m) && !keep.includes(m) && m.type === 'MeshStandardMaterial' && !m.transparent && !m.vertexColors && !textured(m);

/** The serialised fields a fold may change: the material's identity and its colour. */
const UNLOOKED = new Set(['uuid', 'name', 'color']);

/** The mesh's look: every rendering property its material serialises (render state included) but colour, and its shadow flags. */
const lookKey = (o) => {
  const look = Object.entries(o.material.toJSON()).filter(([field]) => !UNLOOKED.has(field));
  return JSON.stringify([look, o.castShadow, o.receiveShadow]);
};

/** The foldable meshes under `root`, grouped by look key. */
function groupByLook(root, keep) {
  const groups = new Map();
  root.traverse((o) => {
    if (!o.isMesh || !foldable(o.material, keep)) return;
    const key = lookKey(o);
    groups.set(key, [...(groups.get(key) ?? []), o]);
  });
  return groups;
}

/** Folds one look group into a single vertex-coloured mesh under `root`; returns the draw calls saved. */
function foldGroup(root, meshes, inverse) {
  if (meshes.length < 2) return 0;
  const parts = meshes.map((m) => placed(m, inverse.clone().multiply(m.matrixWorld)));
  let saved = 0;
  if (sameAttributes(parts)) {
    const merged = concatenate(parts);
    const colors = new Float32Array(merged.attributes.position.count * 3);
    let at = 0;
    meshes.forEach((m, i) => {
      for (let v = 0; v < parts[i].attributes.position.count; v++, at += 3) colors.set([m.material.color.r, m.material.color.g, m.material.color.b], at);
    });
    merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const material = meshes[0].material.clone();
    material.color.setHex(0xffffff);
    material.vertexColors = true;
    const mesh = new THREE.Mesh(merged, material);
    mesh.castShadow = meshes[0].castShadow;
    mesh.receiveShadow = meshes[0].receiveShadow;
    root.add(mesh);
    for (const m of meshes) { m.parent.remove(m); m.geometry.dispose(); }
    saved = meshes.length - 1;
  }
  for (const g of parts) g.dispose();
  return saved;
}

/**
 * Folds the meshes under `root` whose materials differ only in colour into one vertex-coloured mesh per look
 * (materials in `keep`, textured, transparent or vertex-coloured ones stay), then merges the rest by material.
 * Returns the draw calls saved.
 */
export function mergeByLook(root, keep = []) {
  root.updateMatrixWorld(true);
  const inverse = root.matrixWorld.clone().invert();
  let saved = 0;
  for (const meshes of groupByLook(root, keep).values()) saved += foldGroup(root, meshes, inverse);
  return saved + mergeByMaterial(root);
}

/**
 * Runs `build` and merges, anchor by anchor, what it added to each: the new children move into one group
 * on that anchor, merged by material (or folded by look with `fold`), so they still follow it. What an
 * anchor held before is left alone. Returns what `build` returns.
 */
export function mergeAdditions(anchors, build, { fold = false, keep = [] } = {}) {
  const before = anchors.map((anchor) => new Set(anchor.children));
  const result = build();
  anchors.forEach((anchor, i) => {
    const added = anchor.children.filter((child) => !before[i].has(child));
    if (added.length === 0) return;
    const group = new THREE.Group();
    group.add(...added);
    anchor.add(group);
    if (fold) mergeByLook(group, keep);
    else mergeByMaterial(group);
  });
  return result;
}
