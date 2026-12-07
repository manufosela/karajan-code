// KJC-TSK-1894 (the maintainer, 2026-12-06): "El dron del muro, quiero que se vea, no escondido y que
// sea de otro color que el otro dron". The block drone, parked by the warehouse's wall, is seen whole
// from the start and wears orange; the task board's drone keeps Karajan's green.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { DRONE, craneParkAt } from '../public/stage/crane.js';
import { hallWidth, viewCentre } from '../public/stage/layout.js';
import { lineGroups } from '../public/stage/line-layout.js';
import { SHELF_SIZE, rackDepth, rackSpot, rackX } from '../public/stage/warehouse.js';
import { DOCK_ABOVE } from '../public/stage/wall-drone.js';
import { BLOCK_DRONE_COLOURS, DRONE_SHAPE, PAD } from '../public/stage/wall-drone-shape.js';

const COUNTS = [1, 2, 4, 7, 12, 30];
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

// Seen in the browser: right of the warehouse's wall, at mid depth, the 3.8 m high rack stood between
// the camera (front left) and the pad, so the drone was hidden behind the slabs. Its pad goes in front
// of the wall, centred on it, still beside the warehouse, inside what the camera already fits.
describe('the block drone in view', () => {
  const spots = Array.from({ length: SHELF_SIZE }, (_, i) => rackSpot(i).z);
  const rackFront = Math.max(...spots) + (rackDepth() - (Math.max(...spots) - Math.min(...spots))) / 2;

  it('rests in front of the warehouse\'s wall, centred on it, never behind it', () => {
    const park = craneParkAt();
    expect(park.x).toBeCloseTo(rackX());
    expect(park.z - PAD.radius).toBeGreaterThan(rackFront);
    expect(park.z - PAD.radius).toBeLessThanOrEqual(rackFront + DRONE.padGap + 1e-9);
    expect(park.y).toBeCloseTo(DOCK_ABOVE);
  });

  it('stands inside what the camera fits, which stays as it was', () => {
    const park = craneParkAt();
    for (const n of COUNTS) {
      const half = hallWidth(n) / 2;
      expect(park.x + PAD.radius).toBeLessThanOrEqual(viewCentre(n) + half);
      expect(viewCentre(n) + half).toBeCloseTo(lineGroups(n).find((g) => g.id === 'warehouse').to);
    }
  });
});

describe('the block drone colours', () => {
  it('wears orange; the task board drone keeps white and green', () => {
    expect(DRONE_SHAPE.colours).toEqual({ shell: 0xe6eaf0, trim: 0x34e07f });
    expect(BLOCK_DRONE_COLOURS).toEqual({ shell: 0xe6eaf0, trim: 0xf28c28 });
  });

  it('builds the drone, its ring, its light and its pad from the colours it is given', () => {
    const mesh = read('../public/stage/wall-drone-mesh.js');
    expect(mesh).toMatch(/export function createWallDrone\(parent, \{ pad: withPad = true, colours = DRONE_SHAPE\.colours \} = \{\}\)/);
    expect(mesh).toMatch(/droneMaterials\(colours\)/);
    expect(mesh).toMatch(/buildPad\(colours\)/);
  });

  it('dresses both block drones of the hall, and its portrait in the cast, in orange', () => {
    const hall = read('../public/stage/hall.js');
    expect(hall).toMatch(/createWallDrone\(scene, \{ colours: BLOCK_DRONE_COLOURS \}\)/);
    expect(hall).toMatch(/createWallDrone\(scene, \{ pad: false, colours: BLOCK_DRONE_COLOURS \}\)/);
    const portraits = read('../public/stage/legend-portraits.js');
    expect(portraits).toMatch(/id === 'block-drone'\) createWallDrone\(group, \{ colours: BLOCK_DRONE_COLOURS \}\)/);
    expect(portraits).toMatch(/id === 'wall-drone'\) createWallDrone\(group\)/);
  });
});
