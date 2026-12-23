// KJC-TSK-1938, ADR 0081 phase 2: the pilot robot is rebuilt in Blender (bpy) from the film's own geometry,
// so it looks the same. robotParts lists what bpy needs from a robot built by the cast (public/stage/cast):
// the rig's bones, every mesh's triangles in the robot's frame with the bone that carries it, and each
// material's look. The baton stays out: the stage swaps what the hand holds.
// `node --import ./scripts/three-alias.mjs scripts/robot-parts.mjs <out.json> [robot|figure]` writes the conductor's
// (the default) or the agent figure's.
/* global process */
import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import * as THREE from 'three';

import { createContactShadow } from '../public/stage/cast/props.js';
import { createKarajanRobot } from '../assets/robot/karajan-robot.mjs';
import { createAgentFigure } from '../public/stage/agent-figure.js';

const CONDUCTOR = { accent: 0x34e07f, bow: 0xeef1f6, name: 'Karajan Code' };
const round = (v) => Math.round(v * 1e6) / 1e6 + 0;

/**
 * The cast paints the contact shadow's texture on a canvas once and caches it; Node has no canvas. The
 * shadow stays out of the parts, so prime that cache with a blank canvas, without leaving a `document` behind.
 */
function primeContactShadow() {
  if (globalThis.document) return;
  const paint = { createRadialGradient: () => ({ addColorStop() {} }), fillRect() {} };
  globalThis.document = { createElement: () => ({ getContext: () => paint }) };
  try { createContactShadow(); } finally { delete globalThis.document; }
}
primeContactShadow();

/** Bone objects by name, each with its parent bone's name, in rig order. No dots: GLTFLoader strips them. */
function boneObjects(robot) {
  const arm = (side, a) => [
    [`arm${side}`, a.pivot, 'hover'], [`arm${side}Swing`, a.swing, `arm${side}`], [`arm${side}Hand`, a.hand, `arm${side}Swing`],
  ];
  const legs = robot.legL ? [['legL', robot.legL, 'hover'], ['legR', robot.legR, 'hover']] : [];
  return [
    ['hover', robot.hover, null], ['head', robot.head, 'hover'], ['eyes', robot.eyes, 'head'],
    ...arm('L', robot.armL), ...arm('R', robot.armR), ...legs,
  ];
}

function relativeTo(frame, object) {
  return new THREE.Matrix4().copy(frame.matrixWorld).invert().multiply(object.matrixWorld);
}

/**
 * Which role each material object plays, read from the robot's structure, never from its colour: the body's
 * meshes hang from the hover in the order assets/robot/karajan-robot.mjs builds them (the shell first, the
 * first brace's tube sixth and its steel buckle seventh, the bow tie's knot and the neck's bellows last), and
 * the head's third child is its frame, the fourth its visor.
 */
function robotRoles(robot) {
  const body = robot.hover.children.filter((o) => o.isMesh);
  const [bow, rubber] = body.slice(-2);
  const [, , frame, visor] = robot.head.children;
  const named = { white: body[0], grey: body[6], accent: body[5], bow, rubber, frame, visor, glow: robot.eyes.children[0] };
  return rolesOf(named);
}

/**
 * The agent figure's eight roles, read from its structure: the head's box, its bezel and its screen, an eye,
 * the antenna's light, and from the left arm its steel shoulder, rubber elbow and trim ring.
 */
function figureRoles(figure) {
  const [box, frame, screen] = figure.head.children;
  const [metal, , , rubber, , trim] = figure.armL.swing.children;
  const led = figure.head.children.at(-3); // the antenna's tip, just before the eyes and the mouth
  return rolesOf({ paint: box, frame, dark: screen, glow: figure.eyes.children[0], metal, rubber, trim, led });
}

function rolesOf(named) {
  return new Map(Object.entries(named).map(([role, mesh]) => [mesh.material, role]));
}

function lookOf(m) {
  return {
    color: m.color.getHex(), roughness: m.roughness, metalness: m.metalness,
    clearcoat: m.clearcoat ?? 0, clearcoatRoughness: m.clearcoatRoughness ?? 0,
    emissive: m.emissive.getHex(), emissiveIntensity: m.emissiveIntensity,
  };
}

function partOf(mesh, matrix, material, bone) {
  const { attributes, index } = mesh.geometry;
  const normalMatrix = new THREE.Matrix3().getNormalMatrix(matrix);
  const positions = [];
  const normals = [];
  const v = new THREE.Vector3();
  for (let i = 0; i < attributes.position.count; i++) {
    positions.push(...v.fromBufferAttribute(attributes.position, i).applyMatrix4(matrix).toArray());
    normals.push(...v.fromBufferAttribute(attributes.normal, i).applyMatrix3(normalMatrix).normalize().toArray());
  }
  const triangles = index ? Array.from(index.array) : Array.from({ length: attributes.position.count }, (_, i) => i);
  return { material, bone, positions, normals, index: triangles };
}

function nearestBone(object, boneByObject) {
  for (let o = object; o; o = o.parent) if (boneByObject.has(o)) return boneByObject.get(o);
  throw new Error(`robot-parts: mesh "${object.name}" hangs from no bone`);
}

/** The bones, parts and materials of a robot-shaped figure, the roles of its materials given by `roles`. */
function buildParts(robot, roles) {
  robot.root.updateMatrixWorld(true);
  const rig = boneObjects(robot);
  const objectOf = Object.fromEntries(rig.map(([name, object]) => [name, object]));
  const bones = rig.map(([name, object, parent]) => ({
    name, parent, position: new THREE.Vector3().setFromMatrixPosition(relativeTo(parent ? objectOf[parent] : robot.root, object)).toArray().map(round),
  }));
  const held = new Set();
  robot.armR.hand.children.forEach((child) => child.traverse((o) => held.add(o)));
  const boneByObject = new Map(rig.map(([name, object]) => [object, name]));
  const parts = [];
  robot.hover.traverse((o) => {
    if (!o.isMesh || held.has(o)) return;
    const role = roles.get(o.material);
    if (!role) throw new Error(`robot-parts: mesh "${o.name}" uses a material with no role`);
    parts.push(partOf(o, relativeTo(robot.root, o), role, nearestBone(o, boneByObject)));
  });
  const materials = Object.fromEntries([...roles].map(([material, role]) => [role, lookOf(material)]));
  return { bones, parts, materials };
}

/** @param {ReturnType<typeof createKarajanRobot>} robot */
export function robotParts(robot) {
  return buildParts(robot, robotRoles(robot));
}

/** @param {ReturnType<typeof createAgentFigure>} figure */
export function figureParts(figure) {
  return buildParts(figure, figureRoles(figure));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [, , out, kind = 'robot'] = process.argv;
  const builders = {
    robot: () => robotParts(createKarajanRobot(CONDUCTOR)),
    figure: () => figureParts(createAgentFigure({ color: 0xd97757, name: 'agent' })),
  };
  if (!out || !builders[kind]) throw new Error('usage: node --import ./scripts/three-alias.mjs scripts/robot-parts.mjs <out.json> [robot|figure]');
  await writeFile(out, JSON.stringify(builders[kind]()));
}
