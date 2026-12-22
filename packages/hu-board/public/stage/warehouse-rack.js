// KJC-TSK-1704: the warehouse beside the hall: a pallet rack where each stored workshop waits as a
// wooden crate with its short name on its front and top. warehouse.js says where each slab stands.
import * as THREE from 'three';
import { labelAtlas, toCell } from './label-atlas.js';
import { plateName } from './lane-status.js';
import { RACK, levelY, rackDepth, rackFrontZ, rackSpot, rackTop, rackWidth, rackX } from './warehouse.js';
import { concatenate, mergeByLook, mergeByMaterial } from './merge-static.js';

/** A stored workshop's short name: its HU, else the start of its lane's name. */
export const slabLabel = (lane) => /^HU-\d+/.exec(lane)?.[0] ?? plateName(lane).slice(0, 12);

// BoxGeometry face groups: 0 +x, 1 -x, 2 +y, 3 -y, 4 +z, 5 -z.
const SIDE_FACES = [0, 1, 3, 5];
const TOP_AND_FRONT_FACES = [2, 4];
// KJC-TSK-1935: one material for the sides of every slab, shared, so the sides merge into one mesh.
const SIDE_MATERIAL = new THREE.MeshStandardMaterial({ color: 0xa9743f, roughness: 0.7 });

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

/** A crate's face in the cell (x, y, width, height): wood, two plank joints and a paper label with the name. */
function paintName(g, label, x, y, width, height) {
  g.fillStyle = '#b98149';
  g.fillRect(x, y, width, height);
  g.fillStyle = '#7d5128';
  for (const at of [0.32, 0.65]) g.fillRect(x, y + height * at, width, 4);
  g.fillStyle = '#f4ecd8';
  g.fillRect(x + width * 0.17, y + height * 0.17, width * 0.66, height * 0.66);
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = '#2b2118';
  g.font = '700 74px "Inter", sans-serif';
  g.fillText(label, x + width / 2, y + height / 2, width * 0.6);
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
  return new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ map: atlas.texture, roughness: 0.7 }));
}

const POST = 0.09;
const ROOF = 0.07;
const steel = new THREE.MeshStandardMaterial({ color: 0x2b4a6b, roughness: 0.6, metalness: 0.4 });
// The same look as the steel but for the colour, so both fold into one mesh.
const orange = new THREE.MeshStandardMaterial({ color: 0xd8702a, roughness: 0.6, metalness: 0.4 });

const box = (material, [w, h, d], [x, y, z]) => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  mesh.position.set(x, y, z);
  return mesh;
};

/** An upright at each side of each bay's edge, from the floor to under the roof, the end ones inside the depth. */
function uprights() {
  const height = rackTop() - ROOF;
  const front = rackFrontZ();
  return Array.from({ length: RACK.deep + 1 }, (_, edge) => {
    const z = Math.max(front - rackDepth() + POST / 2, Math.min(front - POST / 2, front - edge * RACK.bay));
    return [-1, 1].map((side) => box(steel, [POST, height, POST], [rackX() + side * (rackWidth() - POST) / 2, height / 2, z]));
  }).flat();
}

/** A board under each level, and the roof, 0.05 wider on every side, its top face at rackTop(). */
function boards() {
  const x = rackX();
  const z = rackFrontZ() - rackDepth() / 2;
  const levels = Array.from({ length: RACK.high }, (_, level) =>
    box(orange, [rackWidth(), 0.05, rackDepth()], [x, levelY(level) - RACK.h / 2 - 0.03, z]));
  const roof = box(orange, [rackWidth() + 0.1, ROOF, rackDepth() + 0.1], [x, rackTop() - ROOF / 2, z]);
  return [...levels, roof];
}

/** KJC-TSK-1861: the rack itself, always the same: one vertex-coloured mesh, casting no shadow. */
function frame() {
  const group = new THREE.Group();
  group.add(...uprights(), ...boards());
  mergeByLook(group);
  return group;
}

const dispose = (group) => group.traverse((o) => {
  o.geometry?.dispose();
  for (const m of [o.material ?? []].flat().filter((m) => m !== SIDE_MATERIAL)) { m.map?.dispose(); m.dispose(); }
});

/** Mounts the warehouse on `scene`; `show(lanes)` (by slot, null a gap) rebuilds its crates only when they change. */
export function createRack(scene) {
  const crates = new THREE.Group();
  scene.add(frame(), crates);
  let shown = '';
  return {
    show(lanes) {
      const key = lanes.join('|');
      if (key === shown) return;
      shown = key;
      dispose(crates);
      crates.clear();
      const stored = lanes.map((lane, i) => (lane ? { label: slabLabel(lane), at: rackSpot(i) } : null)).filter(Boolean);
      if (!stored.length) return;
      for (const { at } of stored) crates.add(slabSides(at));
      // KJC-TSK-1935: the slab sides become one mesh.
      mergeByMaterial(crates);
      // KJC-TSK-1948: the names of every slab, one mesh with one atlas texture.
      crates.add(namesMesh(stored.map((s) => s.label), stored.map((s) => s.at)));
    },
  };
}
