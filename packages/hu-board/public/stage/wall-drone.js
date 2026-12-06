// KJC-TSK-1832 (ADR "kj stage en una línea", decision 5, accepted 2026-11-27): "el muro tiene un solo
// dron, grande y bien definido, que lleva y recoge las tarjetas a la vista. Fuera los mensajeros."
// One drone docked over the task wall takes every card errand, one after another: it flies to where
// the card is, takes it, flies it to where it goes, leaves it and comes back, always in sight.
// Pure: wall-drone-mesh.js draws it.
import { wallAt } from './layout.js';
import { DRONE_SHAPE, PAD } from './wall-drone-shape.js';

export const WALL_DRONE_TRIP_MS = 9000;
/** KJC-TSK-1845: how far over the top of the wall its centre rests: on the pad. */
export const DOCK_ABOVE = PAD.height + DRONE_SHAPE.body.radius;
/** Where it rests for `n` lanes: on its pad on top of the wall. */
export const dockAt = (n) => {
  const wall = wallAt(n);
  return { x: wall.x, y: wall.y + wall.height + DOCK_ABOVE, z: wall.z };
};

const CRUISE = 5;
/** Where the carried note hangs: its centre this far under the drone, and how tall it is. */
export const NOTE = { below: 1.1, height: 1 };
const LOW = NOTE.below + NOTE.height / 2 + 0.3; // keeps the note's bottom 0.3 m over the floor

/**
 * KJC-TSK-1493: the two lines of a card's note, its prefix small and its number big,
 * so a long id (OXP-TSK-0123) is read whole instead of cut at the edge.
 */
export function noteLines(id) {
  const cut = id.lastIndexOf('-');
  return cut < 0 ? ['', id] : [id.slice(0, cut), id.slice(cut + 1)];
}

/** The errand a `card` event sets going at `now`, or null when none does. */
export function tripFor(event, now) {
  if (event?.type !== 'card' || event.queued) return null;
  const toWall = event.action === 'add' || event.status === 'done';
  const fetch = event.action === 'move' && event.status === 'running';
  if (!toWall && !fetch) return null;
  return { id: event.id, lane: event.lane ?? 'main', at: now, out: toWall, back: fetch };
}

/** One drone, one errand at a time: each trip starts when it arrives or when the one before ends. */
export function droneTrips(trips) {
  let free = -Infinity;
  return trips.map((trip) => {
    const start = Math.max(trip.start ?? trip.at, free);
    free = start + WALL_DRONE_TRIP_MS;
    return { ...trip, start };
  });
}

// KJC-BUG-0701: the first three legs of an errand, until the drone holds the card.
const APPROACH_MS = 1500;
const DESCEND_MS = 700;
const GRAB_MS = 450;
export const PICKUP_MS = APPROACH_MS + DESCEND_MS + GRAB_MS;

/** An earlier trip of the same card (one that starts before `trip`) is still flying at `now`. */
const earlierTripUnderWay = (scheduled, trip, now) =>
  scheduled.some((t) => t.id === trip.id && t.start < trip.start && now < t.start + WALL_DRONE_TRIP_MS);

/**
 * KJC-BUG-0701: ids of the lane-to-wall trips whose card the drone has not taken yet: it stays on its bench.
 * Codex, PR #5476 (KJC-BUG-0701): a card moved to running and then done has a queued outbound trip while its
 * inbound trip still brings it down from the wall; it waits only once that earlier trip is over.
 */
export const awaitingPickup = (scheduled, now) =>
  new Set(
    scheduled
      .filter((t) => t.out && now < t.start + PICKUP_MS && !earlierTripUnderWay(scheduled, t, now))
      .map((t) => t.id),
  );

const ease = (k) => k * k * (3 - 2 * k);
const high = (p) => ({ ...p, y: CRUISE });

/** The legs of an errand: where each ends, how long it takes, and whether the card is held after it. */
function legsOf(trip, xOf, zOf, n, spotOf) {
  const spot = spotOf(trip) ?? { x: xOf(trip.lane), z: zOf(trip.lane) }; // KJC-BUG-0701: the card's note, or the lane's centre
  const lane = { x: spot.x, y: LOW, z: spot.z };
  const at = wallAt(n);
  const wall = { x: at.x, y: at.y + at.height - 0.1, z: at.z + 0.6 }; // the top of the cards, in sight above the lane rows
  const [from, to] = trip.out ? [lane, wall] : [wall, lane];
  return [
    [high(from), APPROACH_MS, false], [from, DESCEND_MS, false], [from, GRAB_MS, true], [high(from), 700, true],
    [high(to), 2000, true], [to, 700, true], [to, 450, false], [high(to), 700, false], [dockAt(n), 1800, false],
  ];
}

/**
 * Where the drone is at `now` and the card it holds (an id, or null); `scheduled` is droneTrips' answer, `n` the lanes.
 * KJC-BUG-0701: `spotOf(trip)`, the `{ x, z }` of the trip's card on its bench (noteSpotOf), or null.
 */
export function wallDroneAt(scheduled, now, xOf, zOf, n = 1, spotOf = () => null) {
  const dock = dockAt(n);
  const trip = scheduled.find((t) => now >= t.start && now < t.start + WALL_DRONE_TRIP_MS);
  if (!trip) return { ...dock, carrying: null, docked: true };
  let left = now - trip.start;
  let from = dock;
  let carrying = null;
  for (const [to, ms, holds] of legsOf(trip, xOf, zOf, n, spotOf)) {
    if (left < ms) {
      const k = ease(left / ms);
      const at = (axis) => from[axis] + (to[axis] - from[axis]) * k;
      return { x: at('x'), y: at('y'), z: at('z'), carrying, docked: false };
    }
    left -= ms;
    from = to;
    carrying = holds ? trip.id : null;
  }
  return { ...dock, carrying: null, docked: true };
}
