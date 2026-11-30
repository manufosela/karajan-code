// KJC-TSK-1704 (the maintainer, 2026-11-19): "los bloques de trabajo, donde hay agentes, deban estar
// donde están y el resto en otro lado aparte... pero no quiero baile de bloques de trabajo". A workshop
// with nobody in it for a while goes to the warehouse beside the hall; one with an agent, or its
// pipeline running, comes back. Main, the factory's own line, never leaves. Pure: live.js applies it.

import { atHome } from './cards.js';
import { lineGroups } from './line-layout.js';
import { WORKSHOP, workshopAt } from './layout.js';

/** KJC-TSK-1858: the one wall, `high` shelves of `wide` slabs, one slab deep. */
// KJC-BUG-0644 (the maintainer, 2026-11-19): "muy alejado... más cerca del centro y más arriba".
export const RACK = { high: 4, wide: 3, step: 0.62, gap: 0.1, w: 1.8, h: 0.32, d: 0.9 };
export const SHELF_SIZE = RACK.high * RACK.wide;

/** The wall's width: its slabs, the gaps between them and 0.1 m of side panel at each end. */
export const rackWidth = () => RACK.wide * RACK.w + (RACK.wide - 1) * RACK.gap + 0.2;

/** The wall's centre, its right edge 0.2 m before the warehouse stretch ends; the same for any count. */
export const rackX = () => lineGroups(1).find((g) => g.id === 'warehouse').to - 0.2 - rackWidth() / 2;

/** Where slot `i`'s slab stands: row by row from the bottom shelf, left to right, in front of the first workshop row. */
export function rackSpot(i) {
  const column = i % RACK.wide;
  return {
    x: rackX() + (column - (RACK.wide - 1) / 2) * (RACK.w + RACK.gap),
    y: RACK.h / 2 + 0.25 + Math.floor(i / RACK.wide) * RACK.step,
    z: WORKSHOP.z + WORKSHOP.depth / 2 + 0.5 + RACK.d / 2,
  };
}

/**
 * The wall's slots: the SHELF_SIZE lanes of `stored` with the highest `at(lane)`. Those already on
 * `shelf` keep their slot, the rest fill the free ones, lowest first; null is a free slot.
 */
export function shelfNow(shelf, stored, at) {
  const latest = [...stored].toSorted((a, b) => at(b) - at(a)).slice(0, SHELF_SIZE);
  const kept = Array.from({ length: SHELF_SIZE }, (_, i) => (latest.includes(shelf[i]) ? shelf[i] : null));
  const incoming = latest.filter((lane) => !kept.includes(lane));
  return kept.map((lane) => lane ?? incoming.shift() ?? null);
}

/** The newest trace of a lane's state, in ms; 0 without any. */
export function lastActive(laneState) {
  const { denial, verdict, seal, gate, checks, cards } = laneState ?? {};
  const traces = [denial, verdict, seal, gate, ...Object.values(checks ?? {}), ...(cards ?? [])];
  return Math.max(0, ...traces.map((trace) => Date.parse(trace?.at)).filter(Number.isFinite));
}

/** KJC-TSK-1858: lane => ms of its newest trace, its own or a board card's whose home it is among `lanes`. */
export function activityOf(state, lanes) {
  const cards = atHome(state.cards ?? [], lanes);
  return (lane) => Math.max(
    lastActive(state.lanes?.find((l) => l.lane === lane)),
    lastActive({ cards: cards.filter((c) => c.lane === lane) }),
  );
}

/** The floor of a factory seen alone, as `{ x, width, z, depth }`: from 2 m before the booth to 6 m past the mailbox. */
export function floorFor(n) {
  const groups = lineGroups(n);
  const from = groups.find((g) => g.id === 'booth').from - 2;
  const to = groups.find((g) => g.id === 'mailbox').to + 6;
  // KJC-TSK-1842: from 32 m behind z 0 as the fixed floor did, to 6 m past the last row's front edge.
  const front = Math.max(32, workshopAt(n - 1, n).z + WORKSHOP.depth / 2 + 6);
  return { x: (from + to) / 2, width: to - from, z: (front - 32) / 2, depth: front + 32 };
}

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
