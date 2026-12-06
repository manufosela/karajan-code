// KJC-BUG-0701 (codex, kj review): with the bench layout the stage hands it each frame, the wall drone comes down
// to a closed card's note, takes it there and rises from that very spot once the note has left the bench.
import { describe, expect, it } from 'vitest';

import { benchSpots, noteSpotOf } from '../public/stage/bench-notes-layout.js';
import { PICKUP_MS, WALL_DRONE_TRIP_MS, awaitingPickup, droneTrips, tripFor, wallDroneAt } from '../public/stage/wall-drone.js';

const xOf = (lane) => ({ main: -6, a: 6 })[lane];
const zOf = () => 2.5;
const cards = [{ id: 'HU-1', lane: 'a', status: 'done' }, { id: 'HU-5', lane: 'a', status: 'running' }];
const errand = (id, status) => droneTrips([tripFor({ type: 'card', id, lane: 'a', action: 'move', status }, 0)]);

/** What live.js hands the bench notes and the wall drone at `now`: the card of every errand under way is carried. */
function stageAt(scheduled, now) {
  const carried = new Set(scheduled.filter((t) => now < t.start + WALL_DRONE_TRIP_MS).map((t) => t.id));
  const bench = { cards, xOf, zOf, carried, waiting: awaitingPickup(scheduled, now) };
  const drone = wallDroneAt(scheduled, now, xOf, zOf, 1, (trip) => noteSpotOf(trip, bench));
  return { drone, notes: benchSpots(cards, xOf, carried, zOf, bench.waiting) };
}

describe('the wall drone at the bench notes', () => {
  it('takes a closed card where its note is and rises from that spot once the note has left the bench', () => {
    const closed = errand('HU-1', 'done');
    const before = stageAt(closed, PICKUP_MS - 1);
    const note = before.notes.find((s) => s.id === 'HU-1');
    const after = stageAt(closed, PICKUP_MS + 1);
    expect(after.notes.map((s) => s.id)).toEqual(['HU-5']);
    expect(after.drone.carrying).toBe('HU-1');
    for (const { drone } of [before, after]) {
      expect(drone.x).toBeCloseTo(note.x);
      expect(drone.z).toBeCloseTo(note.z);
    }
  });

  it('never jumps along an errand to the wall or back to the bench', () => {
    for (const scheduled of [errand('HU-1', 'done'), errand('HU-5', 'running')]) {
      let last = stageAt(scheduled, 0).drone;
      for (let t = 20; t <= WALL_DRONE_TRIP_MS; t += 20) {
        const { drone } = stageAt(scheduled, t);
        expect(Math.hypot(drone.x - last.x, drone.y - last.y, drone.z - last.z), `t=${t}`).toBeLessThan(0.5);
        last = drone;
      }
    }
  });
});
