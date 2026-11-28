// KJC-TSK-1845 (the maintainer, 2026-11-28: "el dron que coge y recoge cards del tablero es un mierder
// de dron, como los antiguos"; option "Estilo Karajan"): Karajan's tool, so in Karajan's style. A
// round white body like his helmet, a dark visor with glowing eyes, green trim, four rotors with a
// guard ring each, and a gripper that holds the card. Idle, it sits on a round pad on top of the wall,
// its rotors still: it is always there, never out of nowhere. The mesh is three.js (wall-drone-mesh.js),
// checked in the browser; here, its shape and where it rests.
import { describe, expect, it } from 'vitest';

import { wallAt } from '../public/stage/layout.js';
import { DRONE_SHAPE, PAD } from '../public/stage/wall-drone-shape.js';
import { WALL_DRONE_TRIP_MS, dockAt, droneTrips, tripFor, wallDroneAt } from '../public/stage/wall-drone.js';

const xOf = () => 0;
const zOf = () => 2.2;

describe('the wall drone in Karajan\'s style', () => {
  it('has a round body, a visor with eyes, four guarded rotors and a gripper', () => {
    expect(DRONE_SHAPE.body.radius).toBeGreaterThan(0.3);
    expect(DRONE_SHAPE.visor.eyes).toBe(2);
    expect(DRONE_SHAPE.rotors.count).toBe(4);
    expect(DRONE_SHAPE.rotors.guard).toBe(true);
    expect(DRONE_SHAPE.gripper.reach).toBeGreaterThan(0);
  });

  it('wears Karajan\'s colours: a white shell and green trim', () => {
    expect(DRONE_SHAPE.colours.shell).toBe(0xe6eaf0); // cast/robot.js materials.white
    expect(DRONE_SHAPE.colours.trim).toBe(0x34e07f); // Karajan's own accent (crew.js conductor)
  });

  it('rests on a round pad on top of the wall, sitting on it, in sight', () => {
    for (const n of [1, 4]) {
      const wall = wallAt(n);
      const top = wall.y + wall.height;
      expect(PAD.radius).toBeGreaterThan(DRONE_SHAPE.body.radius);
      const dock = dockAt(n);
      expect(dock.x).toBeCloseTo(wall.x);
      expect(dock.y).toBeCloseTo(top + PAD.height + DRONE_SHAPE.body.radius);
    }
  });

  it('says it is docked while it waits, so its rotors stand still, and flying on a trip', () => {
    expect(wallDroneAt([], 0, xOf, zOf)).toMatchObject({ docked: true, carrying: null });
    const [trip] = droneTrips([tripFor({ type: 'card', id: 'HU-1', lane: 'main', action: 'add' }, 0)]);
    expect(wallDroneAt([trip], WALL_DRONE_TRIP_MS / 2, xOf, zOf).docked).toBe(false);
  });
});
