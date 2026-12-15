// KJC-TSK-1950 (ADR 0081 phase 2): only the large meshes cast a shadow; each small one cost a draw call.
import * as THREE from 'three';

export const SHADOW_MIN_RADIUS = 0.35;

const worldScale = new THREE.Vector3();

/**
 * Sets castShadow on every mesh under `object` (itself included): true when its bounding-sphere radius,
 * times its largest world scale component, is at least `minRadius`. The scale of its holders counts.
 */
export const castLargeShadows = (object, minRadius = SHADOW_MIN_RADIUS) => {
  object.updateWorldMatrix(true, true);
  object.traverse((mesh) => {
    if (!mesh.isMesh) return;
    if (mesh.geometry.boundingSphere === null) mesh.geometry.computeBoundingSphere();
    worldScale.setFromMatrixScale(mesh.matrixWorld);
    const reach = mesh.geometry.boundingSphere.radius * Math.max(worldScale.x, worldScale.y, worldScale.z);
    mesh.castShadow = reach >= minRadius;
  });
};
