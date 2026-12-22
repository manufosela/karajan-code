// KJC-TSK-2015: the workshop's light: warm lamps, the room's image-based light and soft shadows.
import * as THREE from 'three';

/** A cool sky, a warm floor bounce, and the one warm sun that casts the shadows. */
export function createLights() {
  const sky = new THREE.HemisphereLight(0xbfd6ee, 0x3a2a1c, 0.7);
  const sun = new THREE.DirectionalLight(0xffe0b8, 1.9);
  sun.position.set(-6, 14, 9);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.radius = 4;
  sun.shadow.normalBias = 0.03;
  Object.assign(sun.shadow.camera, { left: -30, right: 30, top: 14, bottom: -14 });
  return [sky, sun];
}

/** Lights `scene` with a room's reflections; returns the function that releases them. */
export function roomLight(scene, pmrem) {
  const target = pmrem.fromScene(new THREE.RoomEnvironment(), 0.04);
  pmrem.dispose();
  scene.environment = target.texture;
  scene.environmentIntensity = 0.28;
  return () => {
    target.dispose();
    scene.environment = null;
  };
}
