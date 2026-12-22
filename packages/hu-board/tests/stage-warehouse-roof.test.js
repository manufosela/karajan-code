import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from '../public/stage/three-stage.min.js';
import * as warehouse from '../public/stage/warehouse.js';
import { createRack } from '../public/stage/warehouse-rack.js';
import { craneParkAt } from '../public/stage/crane.js';
import { CAMERA, fitWidth, framingOffset } from '../public/stage/camera-fit.js';
import { VIEW_Z, viewCentre } from '../public/stage/layout.js';
import { createWallDrone } from '../public/stage/wall-drone-mesh.js';
import { DOCK_ABOVE } from '../public/stage/wall-drone.js';
import { BLOCK_DRONE_COLOURS } from '../public/stage/wall-drone-shape.js';

let marks;
beforeEach(() => {
  marks = [];
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => new Proxy({}, {
    get: (target, key) => target[key] ?? ((...args) => { if (key === 'fillRect' || key === 'fillText') marks.push({ op: key, style: target.fillStyle, args }); return { width: 10 }; }),
    set: (target, key, value) => { target[key] = value; return true; },
  }) }) });
});
afterEach(() => vi.unstubAllGlobals());

const meshes = (root) => {
  const result = [];
  root.traverse((object) => { if (object.isMesh) result.push(object); });
  return result;
};

describe('the warehouse roof', () => {
  it('is between 0.1 and 0.4 metres above the highest crate', () => {
    expect(typeof warehouse.rackTop).toBe('function');
    if (typeof warehouse.rackTop !== 'function') return;
    const highest = Math.max(...Array.from({ length: warehouse.SHELF_SIZE }, (_, i) => warehouse.rackSpot(i).y + warehouse.RACK.h / 2));
    expect(warehouse.rackTop() - highest).toBeGreaterThanOrEqual(0.1 - 1e-8);
    expect(warehouse.rackTop() - highest).toBeLessThanOrEqual(0.4 + 1e-8);
  });

  it('has a roof and a single two-colour frame without shadows even before show and after emptying', () => {
    const scene = new THREE.Scene();
    const rack = createRack(scene);
    for (const empty of [null, [], Array(warehouse.SHELF_SIZE).fill(null)]) {
      if (empty) rack.show(empty);
      const frame = meshes(scene);
      expect(frame).toHaveLength(1);
      if (frame.length !== 1) continue;
      expect(frame[0].castShadow).toBe(false);
      expect(frame[0].geometry.index.count / 3).toBeGreaterThanOrEqual((2 * (warehouse.RACK.deep + 1) + warehouse.RACK.high + 1) * 12);
      expect(new THREE.Box3().setFromObject(frame[0]).max.y).toBeCloseTo(warehouse.rackTop());
      const colors = frame[0].geometry.attributes.color;
      expect(colors).toBeDefined();
      if (colors) expect(new Set(Array.from({ length: colors.count }, (_, i) => `${colors.getX(i)},${colors.getY(i)},${colors.getZ(i)}`)).size).toBe(2);
    }
  });

  it('paints a paper label and dark name for each stored crate in one atlas', () => {
    const scene = new THREE.Scene();
    createRack(scene).show(['HU-6011-example', 'HU-6012-example']);
    const names = meshes(scene).filter((mesh) => mesh.material.map);
    expect(names).toHaveLength(1);
    expect(marks.filter((mark) => mark.op === 'fillText' && ['HU-6011', 'HU-6012'].includes(mark.args[0]))).toHaveLength(2);
    expect(marks.filter((mark) => mark.op === 'fillRect').length).toBeGreaterThanOrEqual(2);
    const text = marks.find((mark) => mark.op === 'fillText' && mark.args[0] === 'HU-6011');
    const paper = marks.find((mark) => mark.op === 'fillRect');
    expect(text?.style).toBeDefined();
    expect(paper?.style).toBeDefined();
    if (text?.style && paper?.style) {
      const ink = new THREE.Color(text.style);
      const sheet = new THREE.Color(paper.style);
      expect(ink.r + ink.g + ink.b).toBeLessThan(sheet.r + sheet.g + sheet.b);
    }
  });

  it('keeps the whole parked drone in the default view across lane counts', () => {
    const scene = new THREE.Scene();
    const drone = createWallDrone(scene, { colours: BLOCK_DRONE_COLOURS });
    const park = craneParkAt();
    const highest = Math.max(...Array.from({ length: warehouse.SHELF_SIZE }, (_, i) => warehouse.rackSpot(i).y + warehouse.RACK.h / 2));
    const roof = warehouse.rackTop?.() ?? highest + 0.1;
    drone.show({ ...park, y: roof + DOCK_ABOVE, docked: true }, 0);
    scene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(scene);
    for (const n of [1, 2, 4, 7, 12, 30]) for (const aspect of [1.6, 16 / 9, 2]) {
      const offset = framingOffset(fitWidth(n), aspect);
      const camera = new THREE.PerspectiveCamera(CAMERA.fov, aspect, 0.1, 1000);
      camera.position.set(viewCentre(n), offset.y, VIEW_Z + offset.z);
      camera.lookAt(viewCentre(n), 0, VIEW_Z);
      camera.updateMatrixWorld();
      for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
        const projected = new THREE.Vector3(x, y, z).project(camera);
        expect(Math.abs(projected.x), `lanes ${n}, aspect ${aspect}, width`).toBeLessThanOrEqual(1);
        expect(Math.abs(projected.y), `lanes ${n}, aspect ${aspect}, height`).toBeLessThanOrEqual(1);
      }
    }
  });
});
