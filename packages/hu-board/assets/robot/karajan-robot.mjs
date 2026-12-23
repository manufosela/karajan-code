// KJC-TSK-2024 (HU-6045): Karajan's robot with mechanical detail, in about 9,000 triangles (the film's was
// 18,666). Blender builds robot.glb from it (scripts/robot-parts.mjs); the browser never loads this file.
// It answers what cast/robot.js answers (root, hover, head, eyes, armL, armR, pose, setGlow, setBlink) on the
// same bones, so every pose, prop and costume of the stage falls where it did. No baton and no contact shadow:
// the stage adds them (rigged-robot.js). Its arms are the agents' (public/stage/robot-joints.js), its body
// is karajan-body.mjs.
import * as THREE from "three";
import { bolt, box, buildArm, mesh } from "../../public/stage/robot-joints.js";
import { FACING, buildBody } from "./karajan-body.mjs";

const SIDEWAYS = [0, 0, Math.PI / 2]; // a disc on the side
const GLOW = 2.4; // the resting glow of the eyes, as in the cast

function materialsOf(accent, bow) {
  return {
    white: new THREE.MeshPhysicalMaterial({
      color: 0xe6eaf0,
      roughness: 0.3,
      metalness: 0,
      clearcoat: 1,
      clearcoatRoughness: 0.15,
    }),
    // Steel and frame wear a thin lacquer: the glb keeps a clearcoat only where it is above zero, and the stage
    // reads the four shell looks (white, grey, frame, visor) alike.
    grey: new THREE.MeshPhysicalMaterial({
      color: 0x9aa3ad,
      roughness: 0.35,
      metalness: 0.75,
      clearcoat: 0.2,
      clearcoatRoughness: 0.3,
    }),
    rubber: new THREE.MeshStandardMaterial({ color: 0x1a1d22, roughness: 0.85 }),
    frame: new THREE.MeshPhysicalMaterial({
      color: 0x2a3038,
      roughness: 0.4,
      metalness: 0.6,
      clearcoat: 0.2,
      clearcoatRoughness: 0.3,
    }),
    visor: new THREE.MeshPhysicalMaterial({
      color: 0x173247,
      roughness: 0.08,
      clearcoat: 1,
      clearcoatRoughness: 0.04,
    }),
    glow: new THREE.MeshStandardMaterial({
      color: accent,
      emissive: accent,
      emissiveIntensity: GLOW,
    }),
    accent: new THREE.MeshStandardMaterial({
      color: accent,
      roughness: 0.4,
      emissive: accent,
      emissiveIntensity: 0.12,
    }),
    bow: new THREE.MeshPhysicalMaterial({ color: bow, roughness: 0.7 }),
  };
}

// The eyes bone carries what blinks: two eyes and the tilde over the left one. The mouth stays out of it.
function buildFace(m) {
  const eyes = new THREE.Group();
  eyes.position.z = 0.945;
  for (const x of [-0.34, 0.34])
    eyes.add(mesh(new THREE.CapsuleGeometry(0.062, 0.2, 3, 8), m.glow, [x, 0, 0]));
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
    mesh(
      new THREE.CylinderGeometry(0.27, 0.31, 0.2, 24),
      m.white,
      [side * 1.1, 0, 0],
      [0, 0, (side * -Math.PI) / 2]
    ),
    mesh(
      new THREE.TorusGeometry(0.2, 0.022, 5, 18),
      m.glow,
      [side * 1.205, 0, 0],
      [0, Math.PI / 2, 0]
    ),
    mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.08, 16), m.grey, [side * 1.23, 0, 0], SIDEWAYS),
  ]);
}

// The head: a flattened helmet (the hard hat sits on it), a seam round its back, and a framed visor with
// the face. The frame is the head's third child and the visor its fourth: robot-parts.mjs reads them there.
function buildHead(m) {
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

/** @param {{ accent: number, bow?: number, name: string }} options */
export function createKarajanRobot({ accent, bow = accent, name }) {
  const accentColor = new THREE.Color(accent);
  const m = materialsOf(accent, bow);
  const root = new THREE.Group();
  root.name = name;
  const hover = new THREE.Group();
  hover.position.y = 0.1;
  root.add(hover);
  const { head, eyes } = buildHead(m);
  const joints = {
    shell: m.white,
    trim: m.frame,
    finger: m.white,
    joint: m.grey,
    rubber: m.rubber,
  };
  const at = { x: 0.8, y: 1.12 };
  const armL = buildArm(-1, at, joints);
  const armR = buildArm(1, at, joints);
  hover.add(...buildBody(m), head, armL.pivot, armR.pivot);
  hover.traverse((o) => {
    if (o.isMesh) o.castShadow = true;
  });

  return {
    root,
    hover,
    head,
    eyes,
    armL,
    armR,
    /** Glow of eyes and mouth: 0 is off, 1 is the resting glow. */
    setGlow(level) {
      m.glow.emissiveIntensity = GLOW * level;
      m.glow.color.setScalar(0).lerp(accentColor, Math.min(1, level));
    },
    /** 0 = eyes open, 1 = closed. */
    setBlink(amount) {
      eyes.scale.y = 1 - 0.9 * amount;
    },
    /** Pose an arm: spread swings it sideways (0 down, ~2.5 up), forward swings it to the front. */
    pose(which, spread, forward = 0) {
      const a = which === "L" ? armL : armR;
      a.pivot.rotation.z = (which === "L" ? -1 : 1) * spread;
      a.swing.rotation.x = -forward;
    },
  };
}
