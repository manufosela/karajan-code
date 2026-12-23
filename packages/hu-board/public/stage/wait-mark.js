// KJC-TSK-1653 (asked by the maintainer on 2026-11-16): the marks over a waiting host, over its
// label and centred on its head: an amber "!" when it waits for you, a blue hourglass when it
// waits for a process. wait-look.js says which and how they move.
import * as THREE from 'three';
import { mergeByMaterial } from './merge-static.js';

const AMBER = 0xffb347;
const BLUE = 0x4fb3e8;
const GREEN = 0x5fd38d;
const SIZE = 2;
// KJC-TSK-2022: the label stands at 3.6 of the robot's scale, so each mark stands at its own height
// over it: how far it reaches below its centre at SIZE (the "!" its dot, the check its short stroke,
// the hourglass a plate's rim as it turns) keeps its lowest point just above the label.
const OVER_LABEL = 4.35;
const REACH = { alert: 0.18 * SIZE, check: 0.35 * SIZE, hourglass: Math.hypot(0.5, 0.66) * SIZE };
const glow = (color) => new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 1.2 });

function alert() {
  const group = new THREE.Group();
  const bar = new THREE.Mesh(new THREE.CapsuleGeometry(0.16, 0.7, 6, 12), glow(AMBER));
  bar.position.y = 0.75;
  const dot = new THREE.Mesh(new THREE.SphereGeometry(0.18, 16, 12), bar.material);
  group.add(bar, dot);
  return group;
}

function hourglass() {
  const group = new THREE.Group();
  const sand = glow(BLUE);
  for (const side of [-1, 1]) {
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.42, 0.55, 20), sand);
    cone.position.y = side * 0.3;
    cone.rotation.x = side > 0 ? Math.PI : 0;
    group.add(cone);
  }
  const frame = new THREE.MeshStandardMaterial({ color: 0x2a3442 });
  for (const y of [-0.62, 0.62]) {
    const plate = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.08, 20), frame);
    plate.position.y = y;
    group.add(plate);
  }
  return group;
}

// KJC-TSK-1811: a green check over a host with no work left, its short stroke and its long one.
function check() {
  const group = new THREE.Group();
  const ink = glow(GREEN);
  for (const [length, x, y, angle] of [[0.45, -0.32, -0.05, Math.PI / 4], [0.95, 0.12, 0.2, -Math.PI / 5]]) {
    const stroke = new THREE.Mesh(new THREE.CapsuleGeometry(0.14, length, 6, 12), ink);
    stroke.position.set(x, y, 0);
    stroke.rotation.z = angle;
    group.add(stroke);
  }
  return group;
}

/** Puts the marks on `robot` (over its label, centred on its head, in its own frame) and shows the one `look` asks for. */
export function showWaitMark(robot, look) {
  if (!robot.waitMarks) {
    robot.waitMarks = { alert: alert(), hourglass: hourglass(), check: check() };
    for (const [name, mark] of Object.entries(robot.waitMarks)) {
      mergeByMaterial(mark); // KJC-TSK-1966: the parts never move inside a mark, one mesh per material
      mark.position.set(0, OVER_LABEL + REACH[name], 0);
      mark.visible = false;
      robot.hover.add(mark);
    }
  }
  const { alert: bang, hourglass: glass, check: tick } = robot.waitMarks;
  bang.visible = look?.mark === 'alert';
  glass.visible = look?.mark === 'hourglass';
  tick.visible = look?.mark === 'check';
  if (tick.visible) tick.scale.setScalar(SIZE);
  // Big enough to be read from the whole hall.
  if (bang.visible) bang.scale.setScalar(SIZE * look.pulse);
  if (glass.visible) {
    glass.scale.setScalar(SIZE);
    glass.rotation.z = look.spin;
  }
}
