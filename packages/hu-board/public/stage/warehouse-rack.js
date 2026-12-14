// KJC-TSK-1704: the warehouse beside the hall: shelves where each stored workshop waits as a slab
// with its short name on its front and top. warehouse.js says where each slab stands.
import * as THREE from 'three';
import { labelTexture } from './cast/props.js';
import { plateName } from './lane-status.js';
import { RACK, levelY, rackDepth, rackSpot, rackWidth, rackX } from './warehouse.js';
import { mergeByMaterial } from './merge-static.js';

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

/** A slab: its sides in the shared material, and its top and front with the workshop's name. */
function slab(label, at) {
  const sides = new THREE.Mesh(boxFaces(SIDE_FACES), SIDE_MATERIAL);
  const face = new THREE.MeshStandardMaterial({ map: labelTexture(['', label], { height: 150 }), roughness: 0.8 });
  const named = new THREE.Mesh(boxFaces(TOP_AND_FRONT_FACES), face);
  for (const mesh of [sides, named]) mesh.position.set(at.x, at.y, at.z);
  return [sides, named];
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
      lanes.forEach((lane, i) => {
        if (!lane) return;
        group.add(...slab(slabLabel(lane), rackSpot(i)));
      });
      // KJC-TSK-1935: the steel boxes become one mesh, the slab sides one more; each name stays its own.
      mergeByMaterial(group);
    },
  };
}
