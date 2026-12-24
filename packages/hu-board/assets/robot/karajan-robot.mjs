// KJC-TSK-2024 (HU-6045): Karajan's robot with mechanical detail, in about 9,000 triangles (the film's was
// 18,666). Blender builds robot.glb from it (scripts/robot-parts.mjs); the browser never loads this file.
// It answers what cast/robot.js answers (root, hover, head, eyes, armL, armR, pose, setGlow, setBlink) on the
// same bones, so every pose, prop and costume of the stage falls where it did. No baton and no contact shadow:
// the stage adds them (rigged-robot.js). Its arms are the agents' (public/stage/robot-joints.js), its body
// is karajan-body.mjs.
import * as THREE from "three";
import { buildArm } from "../../public/stage/robot-joints.js";
import { buildKarajanHead } from "../../public/stage/karajan-head.js";
import { buildBody } from "./karajan-body.mjs";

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

/** @param {{ accent: number, bow?: number, name: string }} options */
export function createKarajanRobot({ accent, bow = accent, name }) {
  const accentColor = new THREE.Color(accent);
  const m = materialsOf(accent, bow);
  const root = new THREE.Group();
  root.name = name;
  const hover = new THREE.Group();
  hover.position.y = 0.1;
  root.add(hover);
  const { head, eyes } = buildKarajanHead(m);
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
