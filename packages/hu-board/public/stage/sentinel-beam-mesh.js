// KJC-TSK-1843: the Sentinel's watch beam, a thin cone of light from its eyes to the host it
// checks (gold while it watches, red while it answers a denial) and a glowing ring on the floor
// under that host. sentinel-beam.js says where it shines and how strong.
import * as THREE from 'three';

const TONES = { watch: 0xf0c24b, deny: 0xff4d4d };
const PULSE_MS = 600;
const EYES_RADIUS = 0.03;
const HOST_RADIUS = 0.22;
const UP = new THREE.Vector3(0, 1, 0);

const glow = () => new THREE.MeshBasicMaterial({ transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });

/** A unit-long cone along +y from its base (the host's end, wider) to its tip (the eyes, narrow). */
function buildCone() {
  const geometry = new THREE.CylinderGeometry(EYES_RADIUS, HOST_RADIUS, 1, 16, 1, true);
  geometry.translate(0, 0.5, 0);
  return new THREE.Mesh(geometry, glow());
}

/** A thin glowing torus laid flat on the floor (the stage's trimmed three bundle has no RingGeometry). */
function buildRing() {
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.06, 12, 40), glow());
  ring.rotation.x = Math.PI / 2;
  return ring;
}

/** How bright the beam is at `now`: its strength with a slow pulse while it watches, full when it denies. */
const opacityOf = (beam, now) => {
  if (beam.color !== undefined) return beam.strength * 0.6; // KJC-TSK-1874: a lookout beam, in its own colour
  return beam.tone === 'deny' ? 0.75 : beam.strength * (0.45 + 0.15 * Math.sin((2 * Math.PI * now) / PULSE_MS));
};

/** Stretches the cone from `to` (its base) up to `from` (its tip). */
function aim(cone, from, to) {
  const start = new THREE.Vector3(to.x, to.y, to.z);
  const along = new THREE.Vector3(from.x, from.y, from.z).sub(start);
  cone.position.copy(start);
  cone.quaternion.setFromUnitVectors(UP, along.clone().normalize());
  cone.scale.set(1, along.length(), 1);
}

export function createSentinelBeam(scene) {
  const cone = buildCone();
  const ring = buildRing();
  const group = new THREE.Group();
  group.add(cone, ring);
  group.visible = false;
  scene.add(group);
  return {
    group,
    /** Shows `beam` (from beamAt) at `now`; hides it when there is none. */
    show(beam, now) {
      group.visible = beam !== null;
      if (!beam) return;
      aim(cone, beam.from, beam.to);
      ring.position.set(beam.to.x, 0.02, beam.to.z);
      const opacity = opacityOf(beam, now);
      for (const mesh of [cone, ring]) {
        mesh.material.color.setHex(beam.color ?? TONES[beam.tone]); // KJC-TSK-1874: its own colour, if it carries one
        mesh.material.opacity = opacity;
      }
    },
  };
}
