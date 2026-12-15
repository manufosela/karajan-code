// KJC-TSK-1947 (ADR 0081 phase 2): a workshop's TDD traffic light and Sonar light draw their dark base,
// pole and housing as one mesh (merge-static.js); each bulb keeps its own mesh and material, so it still
// lights on its own. The same triangles in the same place: only the draw calls drop.
import { describe, expect, it } from 'vitest';

import { createSonarLight } from '../public/stage/sonar-light.js';
import { createTrafficLightPost } from '../public/stage/traffic-light-post.js';
import * as THREE from '../public/stage/three-stage.min.js';

const meshesOf = (root) => {
  const found = [];
  root.traverse((o) => { if (o.isMesh) found.push(o); });
  return found;
};
const triangles = (mesh) => (mesh.geometry.index ? mesh.geometry.index.count : mesh.geometry.attributes.position.count) / 3;
const box = (root) => {
  root.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(root, true);
};

describe('the merged workshop lights', () => {
  it('draws the TDD post as one dark mesh and its three bulbs', () => {
    const meshes = meshesOf(createTrafficLightPost().group);
    expect(meshes).toHaveLength(4);
    expect(meshes.filter((m) => m.geometry.type === 'SphereGeometry')).toHaveLength(3);
    expect(new Set(meshes.map((m) => m.material)).size).toBe(4);
  });

  it('draws the Sonar light as one dark mesh and its bulb, which still glows', () => {
    const sonar = createSonarLight();
    const meshes = meshesOf(sonar.group);
    expect(meshes).toHaveLength(2);
    const [bulb] = meshes.filter((m) => m.geometry.type === 'SphereGeometry');
    sonar.setLamp('green', 0);
    expect(bulb.material.emissive.getHex()).toBe(0x2aff5a);
  });

  it('keeps every triangle and its place: base, pole and housing as before', () => {
    const post = createTrafficLightPost().group;
    const sonar = createSonarLight().group;
    // The parts before the merge: a 24-sided base, a 12-sided pole, a box housing, 16x12 spheres.
    const base = new THREE.CylinderGeometry(1, 1, 1, 24).index.count / 3;
    const pole = new THREE.CylinderGeometry(1, 1, 1, 12).index.count / 3;
    const housing = new THREE.BoxGeometry(1, 1, 1).index.count / 3;
    const bulb = new THREE.SphereGeometry(1, 16, 12).index.count / 3;
    expect(meshesOf(post).reduce((n, m) => n + triangles(m), 0)).toBe(base + pole + housing + 3 * bulb);
    expect(meshesOf(sonar).reduce((n, m) => n + triangles(m), 0)).toBe(base + pole + bulb);
    expect(box(post).min.y).toBeCloseTo(0, 4);
    expect(box(sonar).min.y).toBeCloseTo(0, 4);
    expect(box(post).max.y).toBeGreaterThan(1);
  });
});
