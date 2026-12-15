// KJC-TSK-1938 (ADR 0081 phase 2, ADR 0082): the pilot robot from robot.glb (scripts/build-robot.sh), a
// rigged mesh per material, answering to the handles of cast/robot.js createRobot so the stage poses it
// as it poses the cast's robot. Board only, loaded by a dynamic import behind ?rig=1 (main.js).
import * as THREE from 'three';
import { createContactShadow } from '../cast/props.js';

const ROBOT_URL = '/stage/board-only/robot.glb';

// The bones the stage poses (each arm's pivot, swing and hand) and the materials it colours: the one list
// the template is checked against when it loads and every robot takes its handles from, so they cannot drift.
const BONES = ['hover', 'head', 'eyes', 'armL', 'armLSwing', 'armLHand', 'armR', 'armRSwing', 'armRHand'];
const MATERIALS = ['accent', 'bow', 'glow'];

/** What `found` holds under each of `names`, refusing at once, by name, every one of them it lacks. */
function required(kind, names, found) {
  const missing = names.filter((name) => !found.has(name));
  if (missing.length > 0) throw new Error(`kj stage: the rigged robot has no ${kind} ${missing.join(', ')}`);
  return Object.fromEntries(names.map((name) => [name, found.get(name)]));
}

/** The bones of `root` the stage poses, by name. */
function bonesOf(root) {
  const found = new Map();
  root.traverse((o) => { if (o.isBone && !found.has(o.name)) found.set(o.name, o); });
  return required('bone', BONES, found);
}

/** The materials of the skinned meshes of `root` the stage colours, by name. */
function materialsOf(root) {
  const found = new Map();
  root.traverse((o) => { if (o.isSkinnedMesh) found.set(o.material.name, o.material); });
  return required('material', MATERIALS, found);
}

/**
 * @param {ArrayBuffer} arrayBuffer the glb's bytes.
 * @returns {Promise<THREE.Object3D>} the template scene; rejected when it lacks a bone the stage poses or a
 * material it colours, so the board keeps the cast's robot (main.js) instead of failing when it builds one.
 */
export async function parseRiggedRobot(arrayBuffer) {
  const gltf = await new THREE.GLTFLoader().parseAsync(arrayBuffer, '');
  bonesOf(gltf.scene);
  materialsOf(gltf.scene);
  return gltf.scene;
}

/** Fetches and parses the pilot robot; fails loudly when the board does not serve it. */
export async function loadRiggedRobot(url = ROBOT_URL) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`kj stage: ${url} answered ${res.status}`);
  return parseRiggedRobot(await res.arrayBuffer());
}

// The cast's shell (cast/robot.js), for the baton.
const shell = (color, extra = {}) => new THREE.MeshPhysicalMaterial({
  color, roughness: 0.3, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.15, ...extra,
});

/** The cast's baton (cast/robot.js buildBaton): same stick, tip, sizes and transform. */
function buildBaton() {
  const baton = new THREE.Group();
  const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.026, 1.45, 10), shell(0xd8dde3, { roughness: 0.25 }));
  stick.position.y = -0.72;
  const tip = new THREE.Mesh(new THREE.SphereGeometry(0.04, 12, 8), shell(0xe6eaf0));
  tip.position.y = -1.45;
  baton.add(stick, tip);
  baton.position.y = -0.95;
  baton.rotation.z = 0.35;
  for (const part of baton.children) part.castShadow = true;
  return baton;
}

/**
 * This robot's own materials, never the template's: the stage repaints some (plumber.js turns the white
 * grey), as it does the cast's own. Accent, bow and glow are coloured as the cast colours them.
 */
function dress(root, accent, bow) {
  root.traverse((o) => {
    if (!o.isSkinnedMesh) return;
    o.castShadow = true;
    o.frustumCulled = false; // its bounds stay where the bones were at rest
    o.material = o.material.clone();
  });
  const own = materialsOf(root);
  own.accent.color.set(accent);
  own.accent.emissive.set(accent);
  own.accent.emissiveIntensity = 0.12;
  own.bow.color.set(bow);
  own.glow.color.set(accent);
  own.glow.emissive.set(accent);
  own.glow.emissiveIntensity = 2.4;
  return own;
}

/** Adds to `owned` what `o` holds that its robot frees: never a skinned mesh's geometry (see disposerOf). */
function collect(o, owned) {
  if (o.isSkinnedMesh) {
    owned.skeletons.add(o.skeleton);
    owned.materials.add(o.material);
    return;
  }
  if (o.geometry) owned.geometries.add(o.geometry);
  if (o.material?.map) owned.textures.add(o.material.map);
  if (o.material) owned.materials.add(o.material);
}

/**
 * What a robot leaving the floor frees, found when it leaves: each skinned mesh's skeleton (its bone
 * texture) and the material dress cloned for it, never its geometry, shared with the template and every
 * other robot; every other mesh (the baton, the shadow, whatever the stage hung on it later) whole: its
 * geometry, its material and the material's map. The props it built for itself (`props`) are its own even
 * once the stage took them off (plumber.js clears the hand for its wrench). Each thing is freed once.
 */
function disposerOf(root, props) {
  return () => {
    const owned = { skeletons: new Set(), materials: new Set(), geometries: new Set(), textures: new Set() };
    for (const tree of [root, ...props]) tree.traverse((o) => collect(o, owned));
    for (const group of Object.values(owned)) for (const thing of group) thing.dispose();
  };
}

const armOf = (bones, side) => ({
  pivot: bones[`arm${side}`], swing: bones[`arm${side}Swing`], hand: bones[`arm${side}Hand`],
});

/**
 * A robot like cast/robot.js createRobot's, from the parsed template.
 * @param {THREE.Object3D} template what parseRiggedRobot answered.
 * @param {{ accent: number, bow?: number, name: string }} look
 */
export function createRiggedRobot(template, { accent, bow = accent, name }) {
  const root = THREE.SkeletonUtils.clone(template);
  root.name = name;
  const own = dress(root, accent, bow);
  const { glow } = own;
  const accentColor = new THREE.Color(accent);
  const bones = bonesOf(root);
  const { hover, head, eyes } = bones;
  const armL = armOf(bones, 'L');
  const armR = armOf(bones, 'R');
  const baton = buildBaton();
  const shadow = createContactShadow();
  armR.hand.add(baton);
  root.add(shadow);
  return {
    root, hover, head, eyes, armL, armR,
    /** Frees what this robot owns when it leaves the floor (agents-floor.js dispose). */
    dispose: disposerOf(root, [baton, shadow]),
    /** Glow of eyes and mouth: 0 is off, 1 is the resting glow. */
    setGlow(level) {
      glow.emissiveIntensity = 2.4 * level;
      glow.color.setScalar(0).lerp(accentColor, Math.min(1, level));
    },
    /** 0 = eyes open, 1 = closed. */
    setBlink(amount) { eyes.scale.y = 1 - 0.9 * amount; },
    /** Pose an arm: spread swings it sideways (0 down, ~2.5 up), forward swings it to the front. */
    pose(arm, spread, forward = 0) {
      const a = arm === 'L' ? armL : armR;
      a.pivot.rotation.z = (arm === 'L' ? -1 : 1) * spread;
      a.swing.rotation.x = -forward;
    },
  };
}
