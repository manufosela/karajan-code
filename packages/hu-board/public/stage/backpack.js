// KJC-TSK-1569 (ADR 0056, point 2, decided by the maintainer on 2026-11-12): a robot carries a
// backpack in the colour of the person it works for. The film's robot is never changed (cast/ is a
// checked copy): the backpack hangs from its hover, on its back.
import * as THREE from 'three';

const PACK = { width: 0.95, height: 0.95, depth: 0.6, y: 0.95, z: -1 };

/**
 * Puts on `robot` a plain backpack in `color` (a number), its owner's, which marks all their
 * robots (KJC-TSK-1603); none for no colour; again for the same colour, nothing.
 */
export function carry(robot, color = null) {
  if (robot.backpack?.color === color) return;
  if (robot.backpack) robot.hover.remove(robot.backpack.group);
  robot.backpack = null;
  if (color === null) return;
  const group = new THREE.Group();
  const bag = new THREE.Mesh(new THREE.BoxGeometry(PACK.width, PACK.height, PACK.depth), new THREE.MeshStandardMaterial({ color, roughness: 0.8 }));
  bag.castShadow = true;
  group.add(bag);
  group.position.set(0, PACK.y, PACK.z);
  robot.hover.add(group);
  robot.backpack = { color, group };
}
