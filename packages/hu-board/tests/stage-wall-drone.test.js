// KJC-TSK-1832 (ADR "kj stage en una línea", decision 5, accepted 2026-11-27): "el muro tiene un solo
// dron, grande y bien definido, que lleva y recoge las tarjetas a la vista. Fuera los mensajeros."
// One drone docked over the task wall takes every card errand, one after another: it flies to where
// the card is, takes it, flies it to where it goes, leaves it and comes back, always in sight.
import { describe, expect, it } from 'vitest';

import { NOTE, PICKUP_MS, WALL_DRONE_TRIP_MS, awaitingPickup, dockAt, droneTrips, tripFor, wallDroneAt } from '../public/stage/wall-drone.js';

const DOCK = dockAt(1); // the dock of a hall of one lane, where the wall is by default (WALL)
import { WALL } from '../public/stage/layout.js';

const xOf = (lane) => ({ main: -6, a: 6 })[lane];
const zOf = () => 2;
const card = (o) => ({ type: 'card', id: 'HU-1', lane: 'a', ...o });

describe('the errands of the cards', () => {
  it('a new card or a done one goes to the wall; a card started comes from it; others make no trip', () => {
    expect(tripFor(card({ action: 'add' }), 5)).toEqual({ id: 'HU-1', lane: 'a', at: 5, out: true, back: false });
    expect(tripFor(card({ action: 'move', status: 'done' }), 5)).toMatchObject({ out: true });
    expect(tripFor(card({ action: 'move', status: 'running' }), 5)).toMatchObject({ out: false, back: true });
    expect(tripFor(card({ action: 'move', status: 'pending' }), 5)).toBeNull();
    expect(tripFor(card({ action: 'add', queued: true }), 5)).toBeNull();
    expect(tripFor({ type: 'other' }, 5)).toBeNull();
  });

  it('one drone: a trip that arrives while it is busy waits for the one before to end', () => {
    const trips = droneTrips([tripFor(card({ action: 'add' }), 0), tripFor(card({ id: 'HU-2', action: 'add' }), 100)]);
    expect(trips[0].start).toBe(0);
    expect(trips[1].start).toBe(WALL_DRONE_TRIP_MS);
    expect(droneTrips([tripFor(card({ action: 'add' }), 0), tripFor(card({ action: 'add' }), 3 * WALL_DRONE_TRIP_MS)])[1].start).toBe(3 * WALL_DRONE_TRIP_MS);
  });

  // The stage keeps the scheduled trips and drops the finished ones each frame: scheduling them again
  // must not move a trip under way back to when its card event came (the drone would jump).
  it('keeps a scheduled trip\'s start once the one before it is gone', () => {
    const [, second] = droneTrips([tripFor(card({ action: 'add' }), 0), tripFor(card({ id: 'HU-2', action: 'add' }), 100)]);
    expect(droneTrips([second])[0].start).toBe(WALL_DRONE_TRIP_MS);
  });
});

describe('wallDroneAt', () => {
  const [toWall] = droneTrips([tripFor(card({ action: 'add' }), 0)]);
  const [fromWall] = droneTrips([tripFor(card({ action: 'move', status: 'running' }), 0)]);

  // KJC-BUG-0701 (the maintainer, 2026-12-05: «el dron recoge una tarjeta cerrada de la nada»): until the
  // drone takes a card at its lane, the card waits there on its bench; once taken, it is in the gripper.
  it('names the cards it still has to pick up at their lanes, until the moment it takes each one', () => {
    const [first, second] = droneTrips([tripFor(card({ action: 'move', status: 'done' }), 0), tripFor(card({ id: 'HU-2', action: 'add' }), 10)]);
    const scheduled = [first, second, fromWall];
    expect(awaitingPickup(scheduled, 0)).toEqual(new Set(['HU-1', 'HU-2']));
    expect(wallDroneAt([first], PICKUP_MS - 1, xOf, zOf).carrying).toBeNull();
    expect(wallDroneAt([first], PICKUP_MS + 1, xOf, zOf).carrying).toBe('HU-1');
    expect(awaitingPickup(scheduled, PICKUP_MS + 1)).toEqual(new Set(['HU-2']));
    expect(awaitingPickup(scheduled, second.start + PICKUP_MS + 1)).toEqual(new Set());
  });

  // KJC-BUG-0701 (#5476, codex): a card started and closed at once is still on its way down from the wall:
  // it waits on the bench only once the trip bringing it is over, never on the bench and in the gripper at once.
  it('does not wait a card on the bench while an earlier trip of the same card is still under way', () => {
    const scheduled = droneTrips([tripFor(card({ action: 'move', status: 'running' }), 0), tripFor(card({ action: 'move', status: 'done' }), 1000)]);
    expect(scheduled[1].start).toBe(WALL_DRONE_TRIP_MS);
    expect(awaitingPickup(scheduled, 3000)).toEqual(new Set());
    expect(awaitingPickup(scheduled, WALL_DRONE_TRIP_MS)).toEqual(new Set(['HU-1']));
  });

  // KJC-BUG-0701 (codex, kj review): it takes the card where its note is on the bench, not at the lane's centre.
  it('comes down to the card\'s own spot when the stage names it, at the lane\'s centre otherwise', () => {
    const spot = { x: xOf('a') + 3.3, z: zOf('a') + 1.2 };
    const spotOf = (trip) => (trip.id === 'HU-1' ? spot : null);
    const grab = wallDroneAt([toWall], PICKUP_MS - 1, xOf, zOf, 1, spotOf);
    expect(grab.x).toBeCloseTo(spot.x);
    expect(grab.z).toBeCloseTo(spot.z);
    expect(wallDroneAt([toWall], PICKUP_MS - 1, xOf, zOf, 1, () => null).x).toBeCloseTo(xOf('a'));
  });

  it('waits docked over the wall, in sight, when it has nothing to carry', () => {
    expect(wallDroneAt([], 50, xOf, zOf)).toMatchObject({ ...DOCK, carrying: null });
    expect(DOCK.x).toBeCloseTo(WALL.x);
    expect(DOCK.y).toBeGreaterThan(WALL.y + WALL.height);
  });

  it('takes a new card from its lane to the wall, carrying it in between', () => {
    const mid = wallDroneAt([toWall], WALL_DRONE_TRIP_MS / 2, xOf, zOf);
    expect(mid.carrying).toBe('HU-1');
    const picks = Array.from({ length: 100 }, (_, i) => wallDroneAt([toWall], (i / 100) * WALL_DRONE_TRIP_MS, xOf, zOf));
    const low = picks.filter((p) => p.y < 2);
    expect(low.some((p) => Math.abs(p.x - xOf('a')) < 0.5)).toBe(true); // down at the lane
    expect(wallDroneAt([toWall], WALL_DRONE_TRIP_MS, xOf, zOf)).toMatchObject({ ...DOCK, carrying: null });
  });

  it('brings a started card from the wall down to its lane', () => {
    const picks = Array.from({ length: 100 }, (_, i) => wallDroneAt([fromWall], (i / 100) * WALL_DRONE_TRIP_MS, xOf, zOf));
    const atLane = picks.findIndex((p) => p.y < 2 && Math.abs(p.x - xOf('a')) < 0.5);
    expect(atLane).toBeGreaterThan(0);
    expect(picks[atLane - 1].carrying).toBe('HU-1');
    expect(picks.at(-1).carrying).toBeNull();
  });

  // #5029 (codex): down at the lane, the note hanging under it went half into the floor.
  it('keeps the card it carries whole above the floor', () => {
    for (const trip of [toWall, fromWall]) {
      for (let t = 0; t <= WALL_DRONE_TRIP_MS; t += 20) {
        const at = wallDroneAt([trip], t, xOf, zOf);
        if (at.carrying) expect(at.y - NOTE.below - NOTE.height / 2, `t=${t}`).toBeGreaterThanOrEqual(0.3);
      }
    }
  });

  it('never jumps: from one moment to the next it moves a short way, and never goes through the floor', () => {
    const step = 20;
    let last = wallDroneAt([toWall], 0, xOf, zOf);
    for (let t = step; t <= WALL_DRONE_TRIP_MS; t += step) {
      const now = wallDroneAt([toWall], t, xOf, zOf);
      expect(Math.hypot(now.x - last.x, now.y - last.y, now.z - last.z), `t=${t}`).toBeLessThan(0.5);
      expect(now.y).toBeGreaterThan(0.5);
      last = now;
    }
  });
});
