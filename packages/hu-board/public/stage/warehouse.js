// KJC-TSK-1704 (the maintainer, 2026-11-19): "los bloques de trabajo, donde hay agentes, deban estar
// donde están y el resto en otro lado aparte... pero no quiero baile de bloques de trabajo". A workshop
// with nobody in it for a while goes to the warehouse beside the hall; one with an agent, or its
// pipeline running, comes back. Main, the factory's own line, never leaves. Pure: live.js applies it.

import { lineGroups } from './line-layout.js';
import { WORKSHOP, workshopAt } from './layout.js';

/** Shelves `high` levels tall, `w` wide, beside the workshops; a slab per stored workshop. */
// KJC-BUG-0644 (the maintainer, 2026-11-19): "muy alejado... más cerca del centro y más arriba".
export const RACK = { high: 6, step: 0.62, bay: 1.15, w: 1.8, h: 0.32, d: 0.9 };

/** KJC-TSK-1857: between two columns of the rack, where the crane's mast stands. */
const COLUMN_GAP = 1.4;

/** KJC-TSK-1830: the first column's x with `n` workshops: the middle of the warehouse's stretch of the line. */
export const rackX = (n) => {
  const { from, to } = lineGroups(n).find((g) => g.id === 'warehouse');
  return (from + to) / 2;
};

/**
 * Where the slab of slot `i` of the warehouse of a hall of `n` workshops stands: bottom shelf first,
 * then the next bay back; KJC-TSK-1857: a full column, then the next one to its right.
 */
// KJC-TSK-1849: the first bay's front is level with rackFront; the rest grow back.
export function rackSpot(i, n) {
  const bay = Math.floor(i / RACK.high);
  const x = rackX(n) + Math.floor(bay / rackDepth(n)) * (RACK.w + COLUMN_GAP);
  const z = rackFront(n) - RACK.d / 2 - (bay % rackDepth(n)) * RACK.bay;
  return { x, y: RACK.h / 2 + 0.25 + (i % RACK.high) * RACK.step, z };
}

/**
 * KJC-TSK-1849: the z of the front of the last workshop row of `n` workshops. KJC-TSK-1857: at least
 * the second row's, so a one-row factory's rack stands in front of the back row's wall.
 */
export const rackFront = (n) => workshopAt(Math.max(n, 3) - 1, n).z + WORKSHOP.depth / 2;

/** KJC-TSK-1857: how many bays deep a column is: those that fit between the first row's front and rackFront. */
export const rackDepth = (n) => Math.floor((rackFront(n) - (WORKSHOP.z + WORKSHOP.depth / 2)) / RACK.bay);

/**
 * The floor of a factory seen alone with `slabs` stored, as `{ x, width, z, depth }`: from 2 m before the
 * booth to 6 m past the mailbox or the rack's last occupied column, whichever is farther.
 */
export function floorFor(n, slabs = 0) {
  const groups = lineGroups(n);
  const from = groups.find((g) => g.id === 'booth').from - 2;
  // KJC-TSK-1857: the rack no longer ends the line and grows to the right with its slabs.
  const rackRight = rackSpot(Math.max(0, slabs - 1), n).x + RACK.w / 2;
  const to = Math.max(groups.find((g) => g.id === 'mailbox').to, rackRight) + 6;
  // KJC-TSK-1842: from 32 m behind z 0 as the fixed floor did, to 6 m past the last row's front edge.
  const front = Math.max(32, workshopAt(n - 1, n).z + WORKSHOP.depth / 2 + 6);
  return { x: (from + to) / 2, width: to - from, z: (front - 32) / 2, depth: front + 32 };
}

/** How many bays `n` slabs fill, all columns together; 0 when empty. */
export const rackBays = (n) => Math.ceil(n / RACK.high);

/** How long a lane stays idle before it is stored: a pause between turns stores nothing. */
export const STORE_AFTER_MS = 15 * 60_000;

/**
 * The lanes stored at `now` out of `lanes`, given the `busy` ones. `since` (lane → first seen idle) is
 * null while the stage opens, which stores every idle lane at once. Returns the set and the new `since`.
 */
export function storedNow(lanes, busy, stored, since, now) {
  const idle = lanes.filter((lane) => lane !== 'main' && !busy.has(lane));
  const next = new Map(idle.map((lane) => [lane, since ? (since.get(lane) ?? now) : -Infinity]));
  const store = new Set(idle.filter((lane) => stored.has(lane) || now - next.get(lane) >= STORE_AFTER_MS));
  return { store, since: next };
}
