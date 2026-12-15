// KJC-TSK-1872: a workshop's Sonar light: one bulb on a short post, blue (pulsing) while its lane is
// analysed, then green or red; dark when off. Its lamp comes from traffic-light.js `sonarLamp`.
import * as THREE from 'three';
import { mergeByMaterial } from './merge-static.js';

const BASE = { radius: 0.26, height: 0.08 };
const POLE = { height: 1.2, radius: 0.06 };
const BULB_RADIUS = 0.2;
const DARK_BULB = 0x1f2a33;
const GLOWS = { blue: 0x4e9bd8, green: 0x2aff5a, red: 0xff2a2a };

const solid = (geometry, material, y, z = 0) => {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(0, y, z);
  return mesh;
};

/** How bright the lamp shines at `now` (ms): blue pulses, the others hold steady. */
const intensityOf = (lamp, now) => (lamp === 'blue' ? 0.4 + 0.6 * Math.abs(Math.sin(now / 300)) : 1);

/** The base, the pole and one bulb on top facing +z, dark. */
export function createSonarLight() {
  const dark = new THREE.MeshStandardMaterial({ color: 0x22262c, roughness: 0.8 });
  const bulb = new THREE.MeshStandardMaterial({ color: DARK_BULB, emissive: 0x000000 });
  const group = new THREE.Group();
  group.add(solid(new THREE.CylinderGeometry(BASE.radius, BASE.radius, BASE.height, 24), dark, BASE.height / 2),
    solid(new THREE.CylinderGeometry(POLE.radius, POLE.radius, POLE.height, 12), dark, POLE.height / 2),
    solid(new THREE.SphereGeometry(BULB_RADIUS, 16, 12), bulb, POLE.height + BULB_RADIUS * 0.8, POLE.radius));
  mergeByMaterial(group);
  return {
    group,
    /** lamp: 'blue' | 'green' | 'red' | null (dark); now: the frame time in ms, for the blue pulse. */
    setLamp(lamp, now) {
      const glow = GLOWS[lamp];
      bulb.emissive.set(glow ?? 0x000000);
      bulb.emissiveIntensity = glow ? intensityOf(lamp, now) : 1;
    },
  };
}
