// KJC-TSK-1705 (the maintainer, 2026-11-19): "pensar algo para que tenga sentido que se muevan... no
// quiero que aparezcan y desaparezcan bloques". A crane carries a workshop between its slab on the
// warehouse's shelves and its slot in the hall: up, across over everyone (growing or shrinking), down.
// Pure: hall.js moves the workshop and its hook with what this says.
import { SHELF_SIZE, rackSpot, rackX } from './warehouse.js';

/** How long it lifts, carries and lowers; the height it carries at; a workshop's size as a slab. */
export const CRANE = { liftMs: 500, carryMs: 1600, lowerMs: 500, top: 4.2, small: 0.27 };
export const CRANE_MS = CRANE.liftMs + CRANE.carryMs + CRANE.lowerMs;

const clamp = (k) => Math.max(0, Math.min(1, k));
const smooth = (k) => k * k * (3 - 2 * k);
const lerp = (a, b, k) => a + (b - a) * k;

/** Where the workshop of `trip` ({ from, to, at }, each { x, y, z, scale }) hangs at `now`; null once it is set down. */
export function craneAt({ from, to, at }, now) {
  const t = Math.max(0, now - at);
  if (t >= CRANE_MS) return null;
  if (t < CRANE.liftMs) return { ...from, y: lerp(from.y, CRANE.top, smooth(t / CRANE.liftMs)) };
  const k = smooth(clamp((t - CRANE.liftMs) / CRANE.carryMs));
  if (t < CRANE.liftMs + CRANE.carryMs) {
    return { x: lerp(from.x, to.x, k), y: CRANE.top, z: lerp(from.z, to.z, k), scale: lerp(from.scale, to.scale, k) };
  }
  return { ...to, y: lerp(CRANE.top, to.y, smooth((t - CRANE.liftMs - CRANE.carryMs) / CRANE.lowerMs)) };
}

// KJC-TSK-1844 (the maintainer, 2026-11-28: "no quiero que aparezcan cosas de la nada"): the crane
// stands by the warehouse all the time. Its hook flies out from the park to the workshop, carries it
// as above, and flies back to park. Nothing appears out of nowhere.
export const FETCH_MS = 1200;
export const RETURN_MS = 1200;
export const CRANE_TRIP_MS = FETCH_MS + CRANE_MS + RETURN_MS;

/** Where the hook rests: KJC-TSK-1861, over the middle of the warehouse's wall, halfway along its depth. */
export const craneParkAt = () => ({ x: rackX(), y: CRANE.top, z: (rackSpot(0).z + rackSpot(SHELF_SIZE - 1).z) / 2 });

const FETCH_FLY = 0.6;
const RETURN_RISE = 0.4;
const overhead =({ x, z }) => ({ x, y: CRANE.top, z });
const between = (a, b, k) => ({ x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k), z: lerp(a.z, b.z, k) });

/** Where the workshop of `trip` hangs at `now`: waiting while the hook comes, carried, then set down (never null). */
export function loadAt(trip, now) {
  const fetch = fetchOf(trip);
  if (now - trip.at < fetch) return { ...trip.from };
  return craneAt(trip, now - fetch) ?? { ...trip.to };
}

/** #5087: a trip turned back (`fetched: true`) has no fetch: the hook already holds the workshop. */
const fetchOf = (trip) => (trip.fetched ? 0 : FETCH_MS);

/** The hook of `trip` at `now`, `{ x, y, z, carrying }`, flying to and from `park`; null once it is back. */
export function hookAt(trip, now, park) {
  const t = Math.max(0, now - trip.at);
  const fetch = fetchOf(trip);
  if (t >= fetch + CRANE_MS + RETURN_MS) return null;
  // KJC-TSK-1844 (#5087): a trip turned back mid-flight fetches from where the hook is (`start`), not the park.
  if (fetch && t <= fetch) return { ...fetchAt(trip.from, trip.start ?? park, t / fetch), carrying: false };
  if (t < fetch + CRANE_MS) {
    const { x, y, z } = loadAt(trip, now);
    return { x, y, z, carrying: true };
  }
  return { ...returnAt(trip.to, park, (t - fetch - CRANE_MS) / RETURN_MS), carrying: false };
}

/** Fetch: park to over `from` in the first 60 %, then down onto it. */
function fetchAt(from, park, k) {
  if (k < FETCH_FLY) return between(park, overhead(from), smooth(k / FETCH_FLY));
  return { x: from.x, y: lerp(CRANE.top, from.y, smooth((k - FETCH_FLY) / (1 - FETCH_FLY))), z: from.z };
}

/** Return: up from `to` in the first 40 %, then over to the park. */
function returnAt(to, park, k) {
  if (k < RETURN_RISE) return { x: to.x, y: lerp(to.y, CRANE.top, smooth(k / RETURN_RISE)), z: to.z };
  return between(overhead(to), park, smooth((k - RETURN_RISE) / (1 - RETURN_RISE)));
}
