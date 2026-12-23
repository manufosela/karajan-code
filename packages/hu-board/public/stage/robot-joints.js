// KJC-TSK-2023: the joints both kinds of robot share, so the agents' robot and Karajan's wear the same arm:
// a steel shoulder under a painted pad, a rubber elbow, a painted forearm and a hand of three fingers.
// The arm knows nothing of who wears it: the materials and the shoulder come as arguments. Light on
// purpose (about 700 triangles an arm), because the board draws many robots at once.
import * as THREE from 'three';

/** A mesh of `geometry` and `material` at `position`, turned by `rotation` (radians). */
export const mesh = (geometry, material, [x, y, z] = [0, 0, 0], [rx, ry, rz] = [0, 0, 0]) => {
  const m = new THREE.Mesh(geometry, material);
  m.position.set(x, y, z);
  m.rotation.set(rx, ry, rz);
  return m;
};

/** A box with rounded edges: `segments` smooth each corner, `round` is its radius. */
export const box = (w, h, d, segments, round) => new THREE.RoundedBoxGeometry(w, h, d, segments, round);

/** A hex bolt head of `material`, lying as `rotation` turns it (a cylinder's axis is y). */
export const bolt = (material, at, rotation) => mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.03, 6), material, at, rotation);

const points = (pairs) => pairs.map(([r, y]) => new THREE.Vector2(r, y));

/** A solid of revolution from (radius, height) pairs: a turned part. */
export const turned = (pairs, segments) => new THREE.LatheGeometry(points(pairs), segments);

/** A rubber bellows from `bottom` up to `top`: `folds` ridges of radius `outer` over `inner`. */
export function bellows({ inner, outer, bottom, top, folds, segments }) {
  const step = (top - bottom) / (folds * 2);
  return turned(Array.from({ length: folds * 2 + 1 }, (_, i) => [i % 2 ? outer : inner, bottom + i * step]), segments);
}

// Each finger: where it leaves the palm (x, z) and how it leans (about x, about z).
// Two in front, a thumb behind.
const FINGERS = [[-0.1, 0.055, 0.25, 0.25], [0.1, 0.055, 0.25, -0.25], [0, -0.11, -0.3, 0]];
const HAND_Y = -0.9; // the hand, under the shoulder

// The hand is the steel palm alone, with no children, because the stage takes whatever hangs under `hand`
// for something the robot holds: agents-floor.js hides it while the robot types, plumber.js clears it for
// its wrench, piece-costume-mesh.js hides it under a prop. Its geometry is raised so it sits where it did.
function buildPalm(joint) {
  const palm = new THREE.CylinderGeometry(0.16, 0.14, 0.15, 12).translate(0, 0.04, 0);
  return mesh(palm, joint, [0, HAND_Y, 0]);
}

// The fingers hang from the swing beside the palm, never under it; nothing turns the hand on its own, so they
// move with it. A fingertip is a rubber ball, so a grip does not look like bare metal. It sits high enough
// that an arm hanging straight down ends at the floor, not under it.
function buildFingers({ finger, rubber }) {
  return FINGERS.flatMap(([x, z, rx, rz]) => [
    mesh(new THREE.CapsuleGeometry(0.055, 0.1, 2, 7), finger, [x, HAND_Y - 0.09, z], [rx, 0, rz]),
    mesh(new THREE.SphereGeometry(0.058, 7, 5), rubber, [x * 0.8, HAND_Y - 0.16, z * 1.25]),
  ]);
}

/**
 * An arm on the side `side` (-1 or 1), its shoulder at `at` ({ x, y }), wearing `shell` (the forearm and
 * the shoulder pad), `trim` (the wrist ring), `finger`, `joint` (steel) and `rubber` (the elbow's bellows
 * and the fingertips). Answers { pivot, swing, hand }, the three the stage poses.
 */
export function buildArm(side, at, { shell, trim, finger, joint, rubber }) {
  const pivot = new THREE.Group();
  pivot.position.set(side * at.x, at.y, 0);
  const swing = new THREE.Group();
  pivot.add(swing);
  swing.add(
    mesh(new THREE.SphereGeometry(0.2, 12, 8), joint),
    mesh(new THREE.SphereGeometry(0.245, 16, 6, 0, Math.PI * 2, 0, Math.PI / 2), shell, [side * 0.03, 0.02, 0], [0, 0, -side * 0.35]),
    mesh(new THREE.CylinderGeometry(0.115, 0.115, 0.2, 10, 1, true), joint, [0, -0.25, 0]),
    mesh(bellows({ inner: 0.118, outer: 0.145, bottom: -0.54, top: -0.32, folds: 4, segments: 12 }), rubber),
    mesh(turned([[0.17, -0.84], [0.195, -0.82], [0.15, -0.53], [0.1, -0.52]], 16), shell),
    mesh(new THREE.CylinderGeometry(0.2, 0.205, 0.05, 16), trim, [0, -0.8, 0]),
  );
  const hand = buildPalm(joint);
  swing.add(hand, ...buildFingers({ finger, rubber }));
  return { pivot, swing, hand };
}
