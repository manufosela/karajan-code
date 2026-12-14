// KJC-TSK-1873 (the maintainer, 2026-12-04): the raised lookout the Sentinel, the Ledger and the Steward watch
// from, out of the row of posts: a deck on four legs with a low rail along its front, dark matte like the posts.
import * as THREE from 'three';
import { LOOKOUT } from './layout.js';
import { mergeByMaterial } from './merge-static.js';

const DECK_THICKNESS = 0.12;
const LEG = 0.1;
const RAIL = { height: 0.22, thickness: 0.05 };

const box = (width, height, depth, material, { x = 0, y = 0, z = 0 } = {}) => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), material);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
};

/** The four legs, from the floor to under the deck, at its corners. */
const legs = (material) => {
  const height = LOOKOUT.height - DECK_THICKNESS;
  const dx = LOOKOUT.width / 2 - LEG / 2;
  const dz = LOOKOUT.depth / 2 - LEG / 2;
  return [[-dx, -dz], [dx, -dz], [-dx, dz], [dx, dz]].map(([x, z]) => box(LEG, height, LEG, material, { x, y: height / 2, z }));
};

/** The lookout, its deck's top at LOOKOUT.height, centred on the origin; its caller places it. */
export function createLookout() {
  const dark = new THREE.MeshStandardMaterial({ color: 0x22262c, roughness: 0.8 });
  const group = new THREE.Group();
  const deck = box(LOOKOUT.width, DECK_THICKNESS, LOOKOUT.depth, dark, { y: LOOKOUT.height - DECK_THICKNESS / 2 });
  const rail = box(LOOKOUT.width, RAIL.height, RAIL.thickness, dark, {
    y: LOOKOUT.height + RAIL.height / 2,
    z: LOOKOUT.depth / 2 - RAIL.thickness / 2,
  });
  group.add(deck, rail, ...legs(dark));
  // KJC-TSK-1935: the six boxes of one material are one mesh.
  mergeByMaterial(group);
  return group;
}
