// KJC-TSK-1832: the one big drone of the task wall: a wide body, four arms with spinning rotors, a
// light underneath and, while it carries a card, the card's note hanging under it. wall-drone.js
// says where it is and what it holds.
import * as THREE from 'three';
import { buildKarajanHead } from './karajan-head.js';
import { NOTE, noteLines } from './wall-drone.js';
import { DRONE_SHAPE, PAD } from './wall-drone-shape.js';
import { mergeByRole } from './role-merge.js';

/** Paints the card's note, its id on a yellow note, in the cell at (`x`, `y`) of `ctx`. */
export function paintNote(ctx, id, x, y, width, height) {
  ctx.fillStyle = '#f0d58c';
  ctx.fillRect(x, y, width, height);
  ctx.fillStyle = '#10161f';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  // KJC-TSK-1493: the prefix small on top, the number big below, each shrunk to fit.
  const [prefix, number] = noteLines(id);
  const fit = (text, size, at) => {
    ctx.font = `700 ${size}px system-ui, sans-serif`;
    const scale = Math.min(1, (width - 24) / Math.max(1, ctx.measureText(text).width));
    ctx.font = `700 ${Math.floor(size * scale)}px system-ui, sans-serif`;
    ctx.fillText(text, x + width / 2, y + at);
  };
  if (prefix) fit(prefix, 36, 42);
  fit(number, 72, prefix ? 106 : 80);
}

/** The card's note, its id painted on it, as the wall shows it (bench-notes.js puts it on the benches too). */
export function cardNote(id) {
  const canvas = Object.assign(document.createElement('canvas'), { width: 256, height: 160 });
  paintNote(canvas.getContext('2d'), id, 0, 0, 256, 160);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return new THREE.Mesh(new THREE.PlaneGeometry(NOTE.height * 1.6, NOTE.height), new THREE.MeshBasicMaterial({ map: texture, side: THREE.DoubleSide }));
}

// KJC-TSK-1845, KJC-TSK-2044: the white, glow and accent in the given `{ shell, trim }` colours (KJC-TSK-1894); the grey and
// the frame are the steel and the dark metal of Karajan's robot (assets/robot/karajan-robot.mjs).
function droneMaterials(colours) {
  const { shell, trim } = colours;
  const coat = (color, extra = {}) => new THREE.MeshPhysicalMaterial({ color, roughness: 0.3, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.15, ...extra });
  return {
    white: coat(shell),
    grey: coat(0x9aa3ad, { roughness: 0.35, metalness: 0.75 }),
    frame: coat(0x2a3038, { roughness: 0.4, metalness: 0.6 }),
    visor: coat(0x173247, { roughness: 0.08, clearcoatRoughness: 0.04 }),
    glow: new THREE.MeshStandardMaterial({ color: trim, emissive: trim, emissiveIntensity: 2.4 }),
    accent: new THREE.MeshStandardMaterial({ color: trim, roughness: 0.4, emissive: trim, emissiveIntensity: 0.12 }),
  };
}

/** Karajan's head as the body (its helmet is about the body radius), with a green trim ring round it. */
function buildBody(mats) {
  const { head } = buildKarajanHead(mats);
  head.position.y = 0;
  head.scale.setScalar(DRONE_SHAPE.body.radius / 1.14); // the helmet is 0.98 * 1.16 wide
  const ring = new THREE.Mesh(new THREE.TorusGeometry(DRONE_SHAPE.body.radius * 1.05, 0.03, 6, 32), mats.accent);
  ring.rotation.x = Math.PI / 2;
  return [head, ring];
}

/** Four arms, each with a rotor inside a thin guard ring; spokes and guards go to `fixed`, the spinning blades to `drone`. Returns the blades. */
function buildRotors(drone, fixed, mats) {
  const { arm: reach, radius } = DRONE_SHAPE.rotors;
  const dark = new THREE.MeshStandardMaterial({ color: 0x1b1f27, roughness: 0.5 });
  return [[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([sx, sz]) => {
    const spoke = new THREE.Mesh(new THREE.BoxGeometry(reach * Math.SQRT2, 0.05, 0.05), mats.frame);
    spoke.position.set(sx * reach * 0.5, 0.1, sz * reach * 0.5);
    spoke.rotation.y = -Math.atan2(sz, sx);
    const guard = new THREE.Mesh(new THREE.TorusGeometry(radius, 0.02, 5, 20), mats.grey);
    guard.rotation.x = Math.PI / 2;
    guard.position.set(sx * reach, 0.1, sz * reach);
    const blade = new THREE.Mesh(new THREE.BoxGeometry(radius * 1.8, 0.015, 0.07), dark);
    blade.position.copy(guard.position);
    fixed.add(spoke, guard);
    drone.add(blade);
    return blade;
  });
}

/** A small gripper: two prongs under the body. */
function buildGripper(mats) {
  const prongs = [-1, 1].map((side) => {
    const prong = new THREE.Mesh(new THREE.BoxGeometry(0.05, DRONE_SHAPE.gripper.reach * 0.5, 0.05), mats.grey);
    prong.position.set(side * 0.12, -DRONE_SHAPE.body.radius * 0.8 - DRONE_SHAPE.gripper.reach * 0.25, 0);
    return prong;
  });
  return prongs;
}

/** The round dark pad, its rim in `colours.trim` (KJC-TSK-1894), the drone rests on; `placePad` puts it under a dock. */
export function buildPad(colours = DRONE_SHAPE.colours) {
  const pad = new THREE.Group();
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(PAD.radius, PAD.radius, PAD.height, 40), new THREE.MeshStandardMaterial({ color: 0x1b1f27, roughness: 0.6 }));
  const rim = new THREE.Mesh(new THREE.TorusGeometry(PAD.radius, 0.03, 6, 32), new THREE.MeshStandardMaterial({ color: colours.trim, emissive: colours.trim, emissiveIntensity: 0.4 }));
  rim.rotation.x = Math.PI / 2;
  rim.position.y = PAD.height / 2;
  pad.add(disc, rim);
  return pad;
}

/** KJC-TSK-1845: the pad sits under the dock: its top face meets the drone's resting height. */
export function placePad(pad, dock) {
  pad.position.set(dock.x, dock.y - DRONE_SHAPE.body.radius - PAD.height / 2, dock.z);
}

/** Mounts the drone on `parent`; `show(pose, now)` flies it, holding the note of `pose.carrying`. `colours` (`{ shell, trim }`) dress the drone and its pad (KJC-TSK-1894). */
export function createWallDrone(parent, { pad: withPad = true, colours = DRONE_SHAPE.colours } = {}) {
  const drone = new THREE.Group();
  const mats = droneMaterials(colours);
  // KJC-TSK-1947, KJC-TSK-1975: the parts that never move go in one group, drawn as one mesh coloured by role; only the blades spin.
  const fixed = new THREE.Group();
  fixed.add(...buildBody(mats), ...buildGripper(mats));
  const rotors = buildRotors(drone, fixed, mats);
  drone.add(fixed);
  mergeByRole(drone, [fixed]);
  const pad = withPad ? buildPad(colours) : null;
  if (pad) parent.add(pad);
  let note = null;
  let noted = null;
  const hold = (id) => {
    if (noted === id) return;
    if (note) {
      drone.remove(note);
      note.material.map.dispose();
      note.material.dispose();
      note.geometry.dispose();
    }
    note = id ? cardNote(id) : null;
    if (note) {
      note.position.y = -NOTE.below;
      drone.add(note);
    }
    noted = id;
  };
  parent.add(drone);
  return {
    group: drone,
    show(pose, now) {
      drone.position.set(pose.x, pose.y, pose.z);
      if (pose.docked && pad) placePad(pad, pose); // docked pose is the dock: the pad stays under it
      else for (const rotor of rotors) rotor.rotation.y = now / 30; // rotors spin only when flying
      hold(pose.carrying);
    },
  };
}
