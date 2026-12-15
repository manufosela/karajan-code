// KJC-TSK-1704: the warehouse beside the hall: shelves where each stored workshop waits as a slab
// with its short name on its front and top. warehouse.js says where each slab stands.
import * as THREE from 'three';
import { labelAtlas, toCell } from './label-atlas.js';
import { plateName } from './lane-status.js';
import { RACK, levelY, rackDepth, rackSpot, rackWidth, rackX } from './warehouse.js';
import { concatenate, mergeByMaterial } from './merge-static.js';

/** A stored workshop's short name: its HU, else the start of its lane's name. */
export const slabLabel = (lane) => /^HU-\d+/.exec(lane)?.[0] ?? plateName(lane).slice(0, 12);

// BoxGeometry face groups: 0 +x, 1 -x, 2 +y, 3 -y, 4 +z, 5 -z.
const SIDE_FACES = [0, 1, 3, 5];
const TOP_AND_FRONT_FACES = [2, 4];
// KJC-TSK-1935: one material for the sides of every slab, shared, so the sides merge into one mesh.
const SIDE_MATERIAL = new THREE.MeshStandardMaterial({ color: 0x243244, roughness: 0.8 });

/** A slab's box keeping only the faces of the given BoxGeometry groups. */
function boxFaces(faces) {
  const geometry = new THREE.BoxGeometry(RACK.w, RACK.h, RACK.d);
  const index = geometry.index.array;
  const kept = geometry.groups
    .filter((g) => faces.includes(g.materialIndex))
    .flatMap((g) => Array.from(index.subarray(g.start, g.start + g.count)));
  geometry.setIndex(kept);
  geometry.clearGroups();
  return geometry;
}

const CELL = { width: 512, height: 150 };

/** A slab's sides, in the shared material. */
function slabSides(at) {
  const sides = new THREE.Mesh(boxFaces(SIDE_FACES), SIDE_MATERIAL);
  sides.position.set(at.x, at.y, at.z);
  return sides;
}

/** What labelTexture(['', label], { height: 150 }) draws, in the cell (x, y, width, height). */
function paintName(g, label, x, y, width, height) {
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = '#e8b04b';
  g.font = '500 44px "JetBrains Mono", monospace';
  g.fillText('', x + width / 2, y + height * 0.3);
  g.fillStyle = '#e2e8f0';
  g.font = '600 74px "Inter", sans-serif';
  g.fillText(label, x + width / 2, y + height * 0.64, width * 0.92);
}

/** Every slab's top and front as one mesh: each at its spot, its uv in its own cell of one atlas of names. */
function namesMesh(labels, spots) {
  const atlas = labelAtlas(labels, CELL, paintName);
  atlas.texture.anisotropy = 8;
  const faces = labels.map((_, i) => {
    const at = spots[i];
    return toCell(boxFaces(TOP_AND_FRONT_FACES).translate(at.x, at.y, at.z), atlas.cellOf(i));
  });
  const geometry = concatenate(faces);
  for (const face of faces) face.dispose();
  return new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ map: atlas.texture, roughness: 0.8 }));
}

const steel = new THREE.MeshStandardMaterial({ color: 0x4a5566, roughness: 0.6, metalness: 0.4 });
const SHARED_MATERIALS = new Set([steel, SIDE_MATERIAL]);

const placed = (geometry, x, y, z) => {
  const mesh = new THREE.Mesh(geometry, steel);
  mesh.position.set(x, y, z);
  return mesh;
};

/** KJC-TSK-1861: the wall's shelves, always the same: a plank under each level, a side panel at each side. */
function shelves() {
  const group = new THREE.Group();
  const x = rackX();
  const depth = rackDepth();
  const z = rackSpot(0).z + RACK.bay / 2 - depth / 2;
  const top = levelY(RACK.high - 1) + RACK.h; // KJC-TSK-1861: by shelf, whatever the slots' order
  for (let level = 0; level < RACK.high; level += 1) {
    const y = levelY(level) - RACK.h / 2 - 0.03;
    group.add(placed(new THREE.BoxGeometry(rackWidth(), 0.05, depth), x, y, z));
  }
  for (const side of [-1, 1]) group.add(placed(new THREE.BoxGeometry(0.05, top, depth), x + side * (rackWidth() / 2 - 0.025), top / 2, z));
  return group;
}

const dispose = (group) => group.traverse((o) => {
  o.geometry?.dispose();
  for (const m of [o.material ?? []].flat().filter((m) => !SHARED_MATERIALS.has(m))) { m.map?.dispose(); m.dispose(); }
});

/** Mounts the warehouse on `scene`; `show(lanes)` (by slot, null a gap) rebuilds it only when they change. */
export function createRack(scene) {
  const group = new THREE.Group();
  scene.add(group);
  let shown = '';
  return {
    show(lanes) {
      const key = lanes.join('|');
      if (key === shown) return;
      shown = key;
      dispose(group);
      group.clear();
      if (!lanes.some(Boolean)) return;
      group.add(shelves());
      const stored = lanes.map((lane, i) => (lane ? { label: slabLabel(lane), at: rackSpot(i) } : null)).filter(Boolean);
      for (const { at } of stored) group.add(slabSides(at));
      // KJC-TSK-1935: the steel boxes become one mesh, the slab sides one more.
      mergeByMaterial(group);
      // KJC-TSK-1948: the names of every slab, one mesh with one atlas texture.
      group.add(namesMesh(stored.map((s) => s.label), stored.map((s) => s.at)));
    },
  };
}
