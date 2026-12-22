// KJC-TSK-1844 (the maintainer, 2026-11-28: "no quiero que aparezcan cosas de la nada, todo lo que
// aparezca, está o aparece desde la cabina"; the warehouse's blocks: "¿cómo se llevan esos bloques?").
// The crane stands by the warehouse all the time, its hook parked over the rack. To move a workshop,
// the hook flies out from there to it, carries it as before, and flies back to park. It never appears
// out of nowhere and never vanishes where it set a workshop down.
// KJC-TSK-1879 (the maintainer, 2026-12-05: «La grua cuando coge un bloque, sale volando, mejor entonces
// que sea un dron»): a drone, not a hook, does it. It rests on its pad on the floor just right of the
// warehouse and flies over the workshop it holds, DRONE.above over its floor at full size.
import { describe, expect, it } from 'vitest';

import { CRANE, CRANE_MS, CRANE_TRIP_MS, DRONE, FETCH_MS, RETURN_MS, craneParkAt, droneOver, hookAt, loadAt } from '../public/stage/crane.js';
import { SHELF_SIZE, rackSpot, rackX } from '../public/stage/warehouse.js';
import * as warehouse from '../public/stage/warehouse.js';
import { DOCK_ABOVE } from '../public/stage/wall-drone.js';
import { PAD } from '../public/stage/wall-drone-shape.js';

const park = craneParkAt(3);
const trip = { from: { x: -10, y: 0, z: 2.2, scale: 1 }, to: { x: 20, y: 1, z: 2.2, scale: CRANE.small }, at: 1000 };

describe('the crane always in sight', () => {
  it('parks the drone on its pad on the roof of the rack', () => {
    const zs = Array.from({ length: SHELF_SIZE }, (_, i) => rackSpot(i).z);
    const centre = (Math.max(...zs) + Math.min(...zs)) / 2;
    expect(park.x).toBeCloseTo(rackX());
    expect(park.z).toBeGreaterThanOrEqual(centre);
    expect(park.z + PAD.radius).toBeLessThanOrEqual(centre + warehouse.rackDepth() / 2);
    expect(park.z - PAD.radius).toBeGreaterThanOrEqual(centre - warehouse.rackDepth() / 2);
    expect(park.y).toBeCloseTo(warehouse.rackTop() + DOCK_ABOVE);
  });

  it('flies its empty hook out from the park to over the workshop, which waits where it is', () => {
    expect(hookAt(trip, trip.at, park)).toMatchObject({ x: park.x, y: park.y, z: park.z, carrying: false });
    expect(loadAt(trip, trip.at + FETCH_MS / 2)).toMatchObject({ x: trip.from.x, y: trip.from.y, z: trip.from.z });
    // Over the workshop it comes down to it before taking it: no jump when the carry starts.
    expect(hookAt(trip, trip.at + FETCH_MS * 0.6, park).y).toBeCloseTo(CRANE.top + DRONE.above * trip.from.scale, 0);
    const before = hookAt(trip, trip.at + FETCH_MS - 1, park);
    const after = hookAt(trip, trip.at + FETCH_MS + 1, park);
    for (const axis of ['x', 'y', 'z']) expect(Math.abs(after[axis] - before[axis])).toBeLessThan(0.05);
    expect(before.y).toBeCloseTo(droneOver(trip.from).y, 1);
  });

  it('rises from the workshop it set down before flying back: no jump when the carry ends', () => {
    const end = trip.at + FETCH_MS + CRANE_MS;
    const before = hookAt(trip, end - 1, park);
    const after = hookAt(trip, end + 1, park);
    for (const axis of ['x', 'y', 'z']) expect(Math.abs(after[axis] - before[axis])).toBeLessThan(0.05);
  });

  it('then carries the workshop as before, the hook with it', () => {
    const now = trip.at + FETCH_MS + CRANE.liftMs + CRANE.carryMs / 2;
    const load = loadAt(trip, now);
    expect(load.y).toBeCloseTo(CRANE.top);
    expect(hookAt(trip, now, park)).toMatchObject({ x: load.x, y: load.y + DRONE.above * load.scale, z: load.z, carrying: true });
    expect(loadAt(trip, trip.at + FETCH_MS + CRANE_MS)).toMatchObject({ x: trip.to.x, y: trip.to.y, z: trip.to.z });
  });

  // #5087 (codex): a trip turned back while the hook already holds the workshop goes on from there.
  it('turned back while carrying, the hook keeps hold and carries at once, with no new fetch', () => {
    const turned = { ...trip, fetched: true };
    expect(hookAt(turned, turned.at, park)).toMatchObject({ ...droneOver(trip.from), carrying: true });
    expect(loadAt(turned, turned.at + CRANE.liftMs)).toMatchObject({ y: CRANE.top });
    expect(hookAt(turned, turned.at + CRANE_MS + RETURN_MS, park)).toBeNull();
  });

  // #5087 (codex): turned back before the hook holds it, the hook fetches from where it is, not the park.
  it('turned back while the hook is still away, it fetches from where the hook is', () => {
    const start = { x: 5, y: CRANE.top, z: 2.2 };
    const turned = { ...trip, start };
    expect(hookAt(turned, turned.at, park)).toMatchObject({ ...start, carrying: false });
    expect(hookAt(turned, turned.at + FETCH_MS - 1, park).x).toBeCloseTo(trip.from.x, 1);
  });

  it('flies over the workshop it holds, lower over a small slab than over a whole workshop', () => {
    expect(DRONE.above).toBeGreaterThan(2);
    expect(droneOver({ x: 1, y: 1, z: 2, scale: 1 })).toEqual({ x: 1, y: 1 + DRONE.above, z: 2 });
    expect(droneOver({ x: 1, y: 1, z: 2, scale: CRANE.small }).y).toBeCloseTo(1 + DRONE.above * CRANE.small);
    const end = trip.at + FETCH_MS + CRANE_MS;
    expect(hookAt(trip, end + 1, park).y).toBeCloseTo(droneOver(trip.to).y, 1);
  });

  it('flies the hook back to park after setting the workshop down, and only then is done', () => {
    const back = trip.at + FETCH_MS + CRANE_MS + RETURN_MS;
    expect(CRANE_TRIP_MS).toBe(FETCH_MS + CRANE_MS + RETURN_MS);
    expect(hookAt(trip, back - 1, park).carrying).toBe(false);
    expect(hookAt(trip, back - 1, park).x).toBeCloseTo(park.x, 0);
    expect(hookAt(trip, back, park)).toBeNull();
  });
});
