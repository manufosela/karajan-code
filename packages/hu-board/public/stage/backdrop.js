// HU-6005: the workshop's back wall: brick, windows, pillars, shelves with crates and plants. Two draws.
import * as THREE from 'three';
import { backdropLayout } from './backdrop-layout.js';
import { brickTexture } from './brick.js';
import { mergeByRole } from './role-merge.js';

const matte = (color, extra) => new THREE.MeshStandardMaterial({ color, roughness: 0.85, ...extra });
const materials = () => ({
  steel: matte(0x23272d, { roughness: 0.55, metalness: 0.4 }),
  pane: matte(0xffd9a0, { emissive: 0xffb56b, emissiveIntensity: 1.15 }),
  wood: matte(0x9a6b43),
  pot: matte(0xc0623a),
  leaves: [matte(0x3f8a4c), matte(0x6db35c)],
});

/** Adds to `group` a mesh of `geometry` in `material` at `[x, y, z]`; it receives shadows and casts none. */
function part(group, geometry, material, position) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(...position);
  mesh.receiveShadow = true;
  group.add(mesh);
  return mesh;
}

const box = (group, size, material, position) => part(group, new THREE.BoxGeometry(...size), material, position);

/** The lit panes and, in front of them, a steel grid of 4 x 2: its upright and level bars in different planes. */
function addWindow(group, { x, y, z, width, height }, { pane, steel }) {
  box(group, [width, height, 0.02], pane, [x, y, z + 0.015]);
  for (let i = 0; i <= 4; i++) box(group, [0.06, height, 0.03], steel, [x + (i / 4 - 0.5) * width, y, z + 0.05]);
  for (let i = 0; i <= 2; i++) box(group, [width, 0.06, 0.03], steel, [x, y + (i / 2 - 0.5) * height, z + 0.06]);
}

function addShelf(group, { x, z, width, depth, boards, thickness }, { wood, steel }) {
  for (const y of boards) box(group, [width, thickness, depth], wood, [x, y, z]);
  const height = boards.at(-1) + 0.05;
  for (const side of [-1, 1]) box(group, [0.05, height, depth], steel, [x + (side * (width - 0.05)) / 2, height / 2, z]);
}

function addCrate(group, { x, y, z, width, height, depth, yaw }, material) {
  part(group, new THREE.RoundedBoxGeometry(width, height, depth, 1, 0.05), material, [x, y, z]).rotation.y = yaw;
}

/** A pot and the leaves that grow from its rim up, each a low sphere flattened, turned about its foot. */
function addPlant(group, { x, z, leaves }, mats) {
  const rim = 0.42;
  part(group, new THREE.CylinderGeometry(0.26, 0.19, rim, 10), mats.pot, [x, rim / 2, z]);
  for (const { rise, yaw, tilt, length, tone } of leaves) {
    const blade = new THREE.SphereGeometry(0.5, 8, 6).scale(0.16, length, 0.06).translate(0, length / 2, 0);
    const leaf = part(group, blade, mats.leaves[tone], [x, rim + rise, z]);
    leaf.rotation.order = 'YXZ';
    leaf.rotation.set(tilt, yaw, 0);
  }
}

/** The dark steel along the wall: the coping over it and the skirting at its foot, and the pillars. */
function addSteelwork(group, { wall, pillars }, { steel }) {
  box(group, [wall.width, 0.1, wall.depth + 0.06], steel, [wall.x, wall.height + 0.05, wall.z]);
  box(group, [wall.width, 0.14, 0.05], steel, [wall.x, 0.07, wall.z + wall.depth / 2 + 0.02]);
  for (const { x, z, width, height, depth } of pillars) box(group, [width, height, depth], steel, [x, height / 2, z]);
}

/** Everything against the wall, merged by role into one mesh. */
function furnishings(layout) {
  const mats = materials();
  const crates = new Map();
  const group = new THREE.Group();
  addSteelwork(group, layout, mats);
  for (const window of layout.windows) addWindow(group, window, mats);
  for (const shelf of layout.shelves) addShelf(group, shelf, mats);
  for (const crate of layout.crates) {
    if (!crates.has(crate.colour)) crates.set(crate.colour, matte(crate.colour));
    addCrate(group, crate, crates.get(crate.colour));
  }
  for (const plant of layout.plants) addPlant(group, plant, mats);
  mergeByRole(group, [group]);
  return group;
}

/** Mounts on `parent` the backdrop of a floor `width` wide centred at `x`. */
export function createBackdrop(parent, floor) {
  const layout = backdropLayout(floor);
  const { x, z, width, height, depth } = layout.wall;
  const brick = new THREE.MeshStandardMaterial({ map: brickTexture(width, height), roughness: 0.9 });
  box(parent, [width, height, depth], brick, [x, height / 2, z]);
  parent.add(furnishings(layout));
}
