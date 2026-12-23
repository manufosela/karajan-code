// KJC-TSK-1814 (decided by the maintainer on 2026-11-27, ADR "kj stage en una línea"): an agent is a
// figure other than Karajan's robot, the same for every agent and painted whole in its agent's colour.
// Where Karajan floats, white, with a round helmet, bow tie and suspenders, the agent stands on two
// legs, with a slim body and a square head whose face is a screen with two round eyes. KJC-TSK-2023 gave it
// mechanical detail (steel, rubber bellows, seams, bolts, an antenna) in about 7,000 triangles. It answers as
// createRobot does (cast/robot.js), so what dresses, poses and seats a robot does the same with it.
import * as THREE from 'three';
import { FIGURE } from './agent-figure-shape.js';
import { createContactShadow } from './cast/props.js';
import { bellows, bolt, box, buildArm, mesh } from './robot-joints.js';

const EYES_LIT = 0xf4f8ff;
const FACING = [Math.PI / 2, 0, 0]; // a disc lying on the front, its face looking forward
const SIDEWAYS = [0, 0, Math.PI / 2]; // a disc on the side, or a mouth lying down

const paintOf = (color) => new THREE.MeshPhysicalMaterial({ color, roughness: 0.38, clearcoat: 0.8, clearcoatRoughness: 0.2 });

/**
 * One leg, a group at its side under the hover: a foot of rubber and paint, a steel shin and a rubber
 * knee. KJC-TSK-2039: `step` moves the whole group to walk. Its top (y 0.44, lifted 0.14 at most) stays
 * inside the rubber waist, which starts at FIGURE.body.bottom, so nothing opens.
 */
function buildLeg(x, m) {
  const leg = new THREE.Group();
  leg.position.x = x;
  leg.add(
    mesh(new THREE.BoxGeometry(0.4, 0.08, 0.62), m.rubber, [0, 0.04, 0.09]),
    mesh(box(0.36, 0.2, 0.54, 2, 0.09), m.paint, [0, 0.17, 0.08]),
    mesh(box(0.37, 0.09, 0.16, 1, 0.04), m.trim, [0, 0.13, 0.3]),
    mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.2, 10, 1, true), m.metal, [0, 0.33, 0]),
    mesh(new THREE.CylinderGeometry(0.15, 0.13, 0.08, 12), m.rubber, [0, 0.4, 0]),
  );
  return leg;
}

// The torso's outline as (radius, height): a waist that swells into the chest and closes at the neck.
const TORSO = [[0.44, 0.64], [0.55, 0.68], [0.6, 0.85], [0.635, 1.1], [0.625, 1.32], [0.54, 1.48], [0.36, 1.6], [0.2, 1.64]];

/** The chest's plate: a trim panel with vent slats, four bolts and the power light. */
function buildChest(m) {
  const slats = [0, 1, 2, 3].map((i) => mesh(new THREE.BoxGeometry(0.26, 0.028, 0.03), m.frame, [-0.11, 1 + i * 0.065, 0.632]));
  const bolts = [[-0.27, 0.93], [0.27, 0.93], [-0.27, 1.27], [0.27, 1.27]].map(([x, y]) => bolt(m.metal, [x, y, 0.63], FACING));
  return [
    mesh(box(0.62, 0.42, 0.12, 1, 0.05), m.trim, [0, 1.1, 0.57]), ...slats, ...bolts,
    mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.02, 12), m.metal, [0.17, 1.19, 0.635], FACING),
    mesh(new THREE.CylinderGeometry(0.048, 0.048, 0.03, 12), m.led, [0.17, 1.19, 0.642], FACING),
  ];
}

/** The body: a rubber waist, the painted torso with two seams, the chest, and a rubber neck. */
function buildBody(m) {
  const outline = new THREE.SplineCurve(TORSO.map(([r, y]) => new THREE.Vector2(r, y))).getPoints(12);
  const seam = (radius, y) => mesh(new THREE.CylinderGeometry(radius, radius, 0.022, 28, 1, true), m.frame, [0, y, 0]);
  return [
    mesh(bellows({ inner: 0.44, outer: 0.52, bottom: FIGURE.body.bottom, top: 0.66, folds: 3, segments: 22 }), m.rubber),
    mesh(new THREE.LatheGeometry(outline, 28), m.paint),
    seam(0.581, 0.76), seam(0.592, 1.42),
    ...buildChest(m),
    mesh(bellows({ inner: 0.17, outer: 0.225, bottom: 1.6, top: 1.82, folds: 3, segments: 14 }), m.rubber),
  ];
}

/** A round ear on `side`: a trim cup, a steel cap and three bolts around it. */
function buildEar(side, m) {
  const bolts = [0, 1, 2].map((i) => (i / 3) * Math.PI * 2).map((a) => bolt(m.metal, [side * 0.985, Math.cos(a) * 0.255, Math.sin(a) * 0.255], SIDEWAYS));
  return [
    mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.12, 20), m.trim, [side * 0.92, 0, 0], SIDEWAYS),
    mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.08, 16), m.metal, [side, 0, 0], SIDEWAYS), ...bolts,
  ];
}

// The antenna stands behind the head so that no hat goes through it (attire.js): the mortarboard reaches
// 0.6 back, the cap is a sphere of 1 drawn from y 0.475 up, the headphones' band stands at z 0. Its
// bracket stays under the cap's rim (top at y 0.46) and reaches the back of the head (z -0.71).
const ANTENNA_Z = -0.78;
const antenna = (m) => [
  mesh(new THREE.BoxGeometry(0.14, 0.2, 0.16), m.metal, [0.55, 0.36, ANTENNA_Z]),
  mesh(new THREE.CylinderGeometry(0.015, 0.022, 0.76, 5, 1, true), m.metal, [0.55, 0.84, ANTENNA_Z]),
  mesh(new THREE.SphereGeometry(0.055, 8, 6), m.led, [0.55, 1.23, ANTENNA_Z]),
];

/** The square head, its face a dark screen in a frame with two round eyes and a short mouth lit in white. */
function buildHead(m) {
  const { y, width, height, depth } = FIGURE.head;
  const head = new THREE.Group();
  head.position.y = y;
  const front = depth / 2;
  const eyes = new THREE.Group();
  eyes.position.z = front + 0.1;
  for (const x of [-0.3, 0.3]) {
    const eye = mesh(new THREE.SphereGeometry(0.13, 14, 8), m.glow, [x, 0.08, 0]);
    eye.scale.z = 0.3;
    eyes.add(eye);
  }
  head.add(
    mesh(box(width, height, depth, 3, 0.36), m.paint),
    mesh(box(1.5, 1.06, 0.16, 2, 0.075), m.frame, [0, 0, front - 0.01]),
    mesh(box(1.34, 0.9, 0.1, 2, 0.045), m.dark, [0, 0, front + 0.045]),
    ...buildEar(-1, m), ...buildEar(1, m), ...antenna(m),
    eyes, mesh(new THREE.CapsuleGeometry(0.035, 0.22, 2, 6), m.glow, [0, -0.24, front + 0.1], SIDEWAYS),
  );
  return { head, eyes };
}

/** The eight materials: the agent's paint and trim, the lit screen, eyes and light, and the steel, rubber and frame. */
function buildMaterials(color) {
  return {
    paint: paintOf(color),
    trim: paintOf(new THREE.Color(color).multiplyScalar(0.62)),
    dark: new THREE.MeshStandardMaterial({ color: 0x1b2029, roughness: 0.3, metalness: 0.3 }),
    glow: new THREE.MeshStandardMaterial({ color: EYES_LIT, emissive: EYES_LIT, emissiveIntensity: 1.6 }),
    metal: new THREE.MeshStandardMaterial({ color: 0x9aa3ad, roughness: 0.35, metalness: 0.75 }),
    rubber: new THREE.MeshStandardMaterial({ color: 0x1a1d22, roughness: 0.85 }),
    frame: new THREE.MeshStandardMaterial({ color: 0x2b313a, roughness: 0.4, metalness: 0.6 }),
    led: new THREE.MeshStandardMaterial({ color: 0x7dffb0, emissive: 0x43f08a, emissiveIntensity: 2.4 }),
  };
}

/**
 * The agent `name` painted whole in `color`, with the interface of createRobot: root, hover, head,
 * eyes, armL and armR (pivot, swing, hand), setGlow, setBlink and pose.
 */
export function createAgentFigure({ color, name }) {
  const m = buildMaterials(color);
  const root = new THREE.Group();
  root.name = name;
  const hover = new THREE.Group();
  root.add(hover, createContactShadow());
  const { head, eyes } = buildHead(m);
  const joints = { shell: m.paint, trim: m.trim, finger: m.trim, joint: m.metal, rubber: m.rubber };
  const armL = buildArm(-1, FIGURE.shoulder, joints);
  const armR = buildArm(1, FIGURE.shoulder, joints);
  const legL = buildLeg(-FIGURE.legs.apart, m);
  const legR = buildLeg(FIGURE.legs.apart, m);
  hover.add(legL, legR, ...buildBody(m), head, armL.pivot, armR.pivot);
  hover.traverse((o) => { if (o.isMesh) o.castShadow = true; });
  const lit = new THREE.Color(EYES_LIT);
  return {
    root, hover, head, eyes, armL, armR, legL, legR,
    /** KJC-TSK-2039: puts a leg `forward` (z) and `lift` (y) from its rest place. */
    step(which, forward, lift) {
      const leg = which === 'L' ? legL : legR;
      leg.position.set(leg.position.x, lift, forward);
    },
    setGlow(level) {
      m.glow.emissiveIntensity = 1.6 * level;
      m.glow.color.setScalar(0).lerp(lit, Math.min(1, level));
    },
    setBlink(amount) { eyes.scale.y = 1 - 0.9 * amount; },
    pose(arm, spread, forward = 0) {
      const a = arm === 'L' ? armL : armR;
      a.pivot.rotation.z = (arm === 'L' ? -1 : 1) * spread;
      a.swing.rotation.x = -forward;
    },
  };
}
