// KJC-TSK-1854: TDD is a traffic light on its own post, with createPiece's { group, setLight }.
import * as THREE from 'three';
import { mergeByMaterial } from './merge-static.js';
import { TRAFFIC_LIGHT_POST, lampLevels } from './traffic-light.js';

const BASE = { radius: 0.32, height: 0.08 };
// Each bulb's colour dark, and what it shines lit.
const BULBS = {
  red: { color: 0x5a1a1a, glow: 0xff2a2a },
  amber: { color: 0x5a4a1a, glow: 0xffb02a },
  green: { color: 0x1a5a2a, glow: 0x2aff5a },
};

/** The lit lamp: red wins over amber, amber over green; null when none is lit. */
function lampOf(gold, red, amber) {
  if (red > 0) return 'red';
  if (amber > 0) return 'amber';
  return gold > 0 ? 'green' : null;
}

const solid = (geometry, material, y, z = 0) => {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(0, y, z);
  return mesh;
};

/** The base, the pole and the housing on it, three bulbs on its front (+z), all dark. */
export function createTrafficLightPost() {
  const { pole, housing, lampRadius, lamps } = TRAFFIC_LIGHT_POST;
  const dark = new THREE.MeshStandardMaterial({ color: 0x22262c, roughness: 0.8 });
  const centre = pole.height + housing.height / 2;
  const group = new THREE.Group();
  group.add(solid(new THREE.CylinderGeometry(BASE.radius, BASE.radius, BASE.height, 24), dark, BASE.height / 2),
    solid(new THREE.CylinderGeometry(pole.radius, pole.radius, pole.height, 12), dark, pole.height / 2),
    solid(new THREE.BoxGeometry(housing.width, housing.height, housing.depth), dark, centre));
  const bulbs = Object.entries(BULBS).map(([name, { color, glow }]) => {
    const material = new THREE.MeshStandardMaterial({ color, emissive: 0x000000 });
    group.add(solid(new THREE.SphereGeometry(lampRadius, 16, 12), material, centre + lamps[name], housing.depth / 2));
    return { name, material, glow };
  });
  mergeByMaterial(group);
  return {
    group,
    /** gold: a green result (0..1); red: a refusal (0..1); amber: a run under way (0..1). */
    setLight(gold, red = 0, amber = 0) {
      const levels = lampLevels(lampOf(gold, red, amber));
      for (const { name, material, glow } of bulbs) material.emissive.set(glow).multiplyScalar(levels[name]);
    },
  };
}
