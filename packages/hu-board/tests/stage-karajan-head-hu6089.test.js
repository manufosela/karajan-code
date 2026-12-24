import { describe, expect, it, vi } from 'vitest';
import * as THREE from '../public/stage/three-stage.min.js';
import * as headModule from '../public/stage/karajan-head.js';
import { createKarajanRobot } from '../assets/robot/karajan-robot.mjs';
import { createWallDrone } from '../public/stage/wall-drone-mesh.js';
import { DRONE_SHAPE } from '../public/stage/wall-drone-shape.js';

const materials = () => Object.fromEntries(['white', 'grey', 'frame', 'visor', 'glow'].map((name) => [name, new THREE.MeshStandardMaterial()]));
const meshes = (root) => {
  const result = [];
  root.traverse((object) => { if (object.isMesh) result.push(object); });
  return result;
};

describe('the shared Karajan head', () => {
  it('returns the head and eyes in their rig positions and uses exactly the supplied materials', () => {
    const supplied = materials();
    const { head, eyes } = headModule.buildKarajanHead(supplied);
    expect(head.isGroup).toBe(true);
    expect(head.position.y).toBe(2.4);
    expect(head.children[2].material).toBe(supplied.frame);
    expect(head.children[3].material).toBe(supplied.visor);
    expect(eyes.parent).toBe(head);
    expect(eyes.position.z).toBe(0.945);
    expect(new Set(meshes(head).map((mesh) => mesh.material))).toEqual(new Set(Object.values(supplied)));
  });

  it('keeps the robot head geometry and materials identical to the shared head', () => {
    const robot = createKarajanRobot({ accent: 0x34e07f, bow: 0xeef1f6, name: 'Karajan Code' });
    const shared = headModule.buildKarajanHead(materials());
    const geometry = (head) => meshes(head).map((mesh) => ({
      positions: Array.from(mesh.geometry.attributes.position.array),
      index: mesh.geometry.index ? Array.from(mesh.geometry.index.array) : null,
      position: mesh.position.toArray(), rotation: mesh.rotation.toArray(), scale: mesh.scale.toArray(),
    }));
    expect(geometry(robot.head)).toEqual(geometry(shared.head));
  });

  it('builds the drone with the shared head at the body radius', () => {
    const spy = vi.spyOn(headModule, 'buildKarajanHead');
    try {
      createWallDrone(new THREE.Group());
      expect(spy).toHaveBeenCalledOnce();
      const { head } = spy.mock.results[0].value;
      expect(head.position.y).toBe(0);
      expect(head.scale.toArray()).toEqual(Array(3).fill(DRONE_SHAPE.body.radius / 1.14));
    } finally {
      spy.mockRestore();
    }
  });
});
