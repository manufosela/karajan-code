// Karajan's head: a flattened helmet, a seam round its back, a framed visor with the face (two glowing eyes,
// the tilde over the left one and a small V mouth) and an ear on each side. Two users build it: Blender's
// build of Karajan's robot (assets/robot/karajan-robot.mjs) and the drones (wall-drone-mesh.js, KJC-TSK-2044),
// so the browser loads it now. The caller gives the materials: white, grey, frame, visor and glow.
import * as THREE from 'three';
import { bolt, box, mesh } from './robot-joints.js';

const FACING = [Math.PI / 2, 0, 0]; // a disc lying on the front, its face looking forward
const SIDEWAYS = [0, 0, Math.PI / 2]; // a disc on the side

// The eyes bone carries what blinks: two eyes and the tilde over the left one. The mouth stays out of it.
function buildFace(m) {
  const eyes = new THREE.Group();
  eyes.position.z = 0.945;
  for (const x of [-0.34, 0.34]) eyes.add(mesh(new THREE.CapsuleGeometry(0.062, 0.2, 3, 8), m.glow, [x, 0, 0]));
  const tilde = Array.from(
    { length: 13 },
    (_, i) => new THREE.Vector3(-0.15 + (i / 12) * 0.3, Math.sin((i / 12) * Math.PI * 2) * 0.035, 0)
  );
  const wave = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(tilde), 12, 0.03, 5);
  eyes.add(mesh(wave, m.glow, [-0.34, 0.25, 0]));
  const mouth = [-1, 1].map((s) => {
    const lip = new THREE.CapsuleGeometry(0.026, 0.09, 2, 6);
    return mesh(lip, m.glow, [s * 0.04, -0.27, 0.945], [0, 0, -s * 0.6]);
  });
  return { eyes, mouth };
}

function buildEars(m) {
  return [-1, 1].flatMap((side) => [
    mesh(new THREE.CylinderGeometry(0.27, 0.31, 0.2, 24), m.white, [side * 1.1, 0, 0], [0, 0, (side * -Math.PI) / 2]),
    mesh(new THREE.TorusGeometry(0.2, 0.022, 5, 18), m.glow, [side * 1.205, 0, 0], [0, Math.PI / 2, 0]),
    mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.08, 16), m.grey, [side * 1.23, 0, 0], SIDEWAYS),
  ]);
}

/**
 * The head: a flattened helmet (the hard hat sits on it), a seam round its back, and a framed visor with
 * the face. The frame is the head's third child and the visor its fourth: robot-parts.mjs reads them there.
 * @param {{ white: object, grey: object, frame: object, visor: object, glow: object }} m
 */
export function buildKarajanHead(m) {
  const head = new THREE.Group();
  head.position.y = 2.4;
  const helmet = mesh(new THREE.SphereGeometry(0.98, 36, 20), m.white);
  helmet.scale.set(1.16, 0.9, 0.86);
  const seam = mesh(new THREE.TorusGeometry(0.985, 0.013, 4, 40), m.frame, [0, 0, -0.16]);
  seam.scale.set(1.145, 0.888, 1);
  const { eyes, mouth } = buildFace(m);
  const bolts = [
    [-0.82, 0.48],
    [0.82, 0.48],
    [-0.82, -0.48],
    [0.82, -0.48],
  ].map(([x, y]) => bolt(m.grey, [x, y, 0.88], FACING));
  const frame = mesh(box(1.8, 1.16, 0.3, 3, 0.14), m.frame, [0, 0, 0.73]);
  const visor = mesh(box(1.58, 0.95, 0.26, 3, 0.12), m.visor, [0, 0, 0.8]);
  head.add(helmet, seam, frame, visor, ...bolts, ...buildEars(m), eyes, ...mouth);
  return { head, eyes };
}
