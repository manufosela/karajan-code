// KJC-TSK-2024 (HU-6045): the body of Karajan's robot, all that hangs from its hover bone but the head and
// the arms (karajan-robot.mjs builds them): the shell with its seams, the nozzle it floats on, the two
// braces with their steel, the bow tie and the neck's bellows.
import * as THREE from "three";
import { bellows, box, mesh } from "../../public/stage/robot-joints.js";

export const FACING = [Math.PI / 2, 0, 0]; // a disc lying on the front, its face looking forward

// The body's outline as (radius, height), at its widest 0.84: with the suspenders and their steel sunk into it,
// nothing on it but the bow tie reaches further than 0.865 from its axis between heights 0.3 and 1.2, so it
// pokes through none of the pieces' coats (piece-costume-mesh.js) nor the plumber's overalls (plumber.js).
const BODY = [
  [0.3, 0.1],
  [0.62, 0.14],
  [0.785, 0.36],
  [0.84, 0.66],
  [0.785, 0.96],
  [0.64, 1.22],
  [0.42, 1.4],
  [0.24, 1.46],
];
const STRAP = 0.045; // a suspender's radius
const OUTLINE = new THREE.SplineCurve(BODY.map(([r, y]) => new THREE.Vector2(r, y))).getPoints(16);

/** The body's radius at height `y`, along its outline: what lets the braces and the seams hug it. */
const radiusAt = (y) => {
  const i = Math.max(
    1,
    OUTLINE.findIndex((p) => p.y >= y)
  );
  const [a, b] = [OUTLINE[i - 1], OUTLINE[i]];
  return a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y);
};

/** A steel piece of `geometry` on the suspender at `p`: centred on the shell, so half of it shows, facing out. */
function steelOn(p, geometry, m, tilt = 0) {
  const angle = Math.atan2(p.x, p.z);
  const r = radiusAt(p.y);
  return mesh(geometry, m.grey, [Math.sin(angle) * r, p.y, Math.cos(angle) * r], [tilt, angle, 0]);
}

// A suspender in the member's colour that follows the body from the neck to the hip, ending in a steel
// buckle, with a steel clip halfway and three vents on the side. It lies sunk half its radius in the shell,
// so the outer half of its radius stands out of it, and its steel sits just over it.
function buildBrace(side, m) {
  const points = Array.from({ length: 13 }, (_, i) => {
    const u = i / 12;
    const y = 1.3 - u * 0.96;
    const x = side * (0.27 + u * 0.2);
    return new THREE.Vector3(
      x,
      y,
      Math.sqrt(Math.max((radiusAt(y) - STRAP / 2) ** 2 - x * x, 0.01))
    );
  });
  const vents = [0, 1, 2].map((i) => {
    const y = 0.6 + i * 0.08;
    const a = side * 1.35;
    return mesh(
      new THREE.BoxGeometry(0.2, 0.03, 0.03),
      m.frame,
      [Math.sin(a) * radiusAt(y), y, Math.cos(a) * radiusAt(y)],
      [0, a, 0]
    );
  });
  return [
    mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 14, STRAP, 5), m.accent),
    steelOn(points.at(-1), box(0.13, 0.16, 0.06, 1, 0.025), m, 0.3),
    steelOn(points[7], box(0.13, 0.07, 0.05, 1, 0.02), m),
    ...vents,
  ];
}

function buildBowTie(m) {
  const z = radiusAt(1.3) + 0.09;
  const wings = [-1, 1].flatMap((side) => [
    mesh(
      new THREE.ConeGeometry(0.17, 0.3, 4),
      m.bow,
      [side * 0.17, 1.31, z],
      [Math.PI / 4, 0, (side * Math.PI) / 2]
    ),
    mesh(new THREE.BoxGeometry(0.17, 0.012, 0.02), m.frame, [side * 0.17, 1.31, z + 0.11]),
  ]);
  // The knot comes last of the bow's parts: robot-parts.mjs reads the bow's role from it.
  return [...wings, mesh(box(0.1, 0.13, 0.12, 1, 0.035), m.bow, [0, 1.31, z + 0.05])];
}

// The body is what hangs from the hover bone, in this order (robot-parts.mjs reads each role from its place):
// shell, two seams, nozzle, ring of light, a brace, then the other, the bow tie and the neck's bellows last.
// `m` holds the robot's materials by role, as karajan-robot.mjs makes them.
export function buildBody(m) {
  const seam = (y) =>
    mesh(
      new THREE.CylinderGeometry(
        radiusAt(y + 0.011) + 0.005,
        radiusAt(y - 0.011) + 0.005,
        0.022,
        32,
        1,
        true
      ),
      m.frame,
      [0, y, 0]
    );
  return [
    mesh(new THREE.LatheGeometry(OUTLINE, 32), m.white),
    seam(0.42),
    seam(1.12),
    // What it floats on: a steel nozzle with a ring of its light.
    mesh(new THREE.CylinderGeometry(0.5, 0.36, 0.14, 24), m.frame, [0, 0.08, 0]),
    mesh(new THREE.TorusGeometry(0.4, 0.03, 5, 28), m.glow, [0, 0.01, 0], FACING),
    ...buildBrace(-1, m),
    ...buildBrace(1, m),
    ...buildBowTie(m),
    mesh(
      bellows({ inner: 0.22, outer: 0.28, bottom: 1.42, top: 1.64, folds: 3, segments: 14 }),
      m.rubber
    ),
  ];
}
