// KJC-TSK-1462 (ADR 0050, point 3): where each card in progress sits in its lane's workshop
// while the work lasts; KJC-TSK-1860: at the front of the pad. Pure: bench-notes.js puts the notes there.
import { WORKSHOP } from './layout.js';

export const NOTE_GAP = 0.9; // metres between two notes of one lane
// KJC-TSK-1860: a note's scale, height and tilt; dz from the workshop's centre, and `right`, the last note's x.
export const BENCH_NOTE = { size: 0.5, y: 0.32, tilt: -0.4, dz: 1.2, right: WORKSHOP.width / 2 - 0.5 };

/**
 * The spot of each card in progress at the front of its pad (KJC-TSK-1860), `{ id, x, z }`; one a robot is still
 * carrying (`carried` ids) is not there yet, nor one without a lane (KJC-TSK-1586: its lane is gone). `xOf(lane)`, `zOf(lane)`: the centre of a lane's workshop.
 * KJC-BUG-0701: a card in `waiting` (the wall drone has yet to pick it up) stays on its bench whatever its status, even if carried.
 */
export function benchSpots(cards, xOf, carried, zOf = () => WORKSHOP.z, waiting = new Set()) {
  const onBench = (c) => waiting.has(c.id) || (c.status === 'running' && !carried.has(c.id));
  const byLane = Map.groupBy(cards.filter((c) => c.lane !== null && onBench(c)), (c) => c.lane ?? 'main');
  return [...byLane].flatMap(([lane, here]) => here.map((c, i) => ({
    id: c.id,
    x: xOf(lane) + BENCH_NOTE.right - (here.length - 1 - i) * NOTE_GAP,
    z: zOf(lane) + BENCH_NOTE.dz,
  })));
}

/**
 * KJC-BUG-0701: the `{ id, x, z }` of the trip's card in the bench notes' own layout, or null when it has none: lane to
 * wall (`out`), where it waits for the drone (kept there once taken, so the drone rises from it); wall to lane, where it lands.
 */
export function noteSpotOf(trip, { cards, xOf, zOf = () => WORKSHOP.z, carried, waiting = new Set() }) {
  const self = new Set([trip.id]);
  const [held, waits] = trip.out ? [carried, waiting.union(self)] : [carried.difference(self), waiting];
  return benchSpots(cards, xOf, held, zOf, waits).find((s) => s.id === trip.id) ?? null;
}
