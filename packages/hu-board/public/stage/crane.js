// KJC-TSK-1705 (the maintainer, 2026-11-19): "pensar algo para que tenga sentido que se muevan... no
// quiero que aparezcan y desaparezcan bloques". A workshop is carried between its slab on the
// warehouse's shelves and its slot in the hall: up, across over everyone (growing or shrinking), down.
// KJC-TSK-1879 (the maintainer, 2026-12-05: "La grua cuando coge un bloque, sale volando, mejor
// entonces que sea un dron"): a drone does the carrying, not a hook on a crane.
// Pure: hall.js moves the workshop and its drone with what this says.
import { SHELF_SIZE, rackDepth, rackSpot, rackX } from './warehouse.js';
import { DOCK_ABOVE } from './wall-drone.js';
import { PAD } from './wall-drone-shape.js';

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

// KJC-TSK-1844 (the maintainer, 2026-11-28: "no quiero que aparezcan cosas de la nada"): the drone
// rests by the warehouse all the time. It flies out from its pad to the workshop, carries it
// as above, and flies back to park. Nothing appears out of nowhere.
export const FETCH_MS = 1200;
export const RETURN_MS = 1200;
export const CRANE_TRIP_MS = FETCH_MS + CRANE_MS + RETURN_MS;

/** How far over a workshop's floor the drone flies at full size, and how far in front of the warehouse's wall the pad's edge stands. */
export const DRONE = { above: 2.6, padGap: 0.5 };

/** Where the drone flies to carry a thing hanging at `pose`: DRONE.above (scaled) over it. */
export const droneOver = ({ x, y, z, scale = 1 }) => ({ x, y: y + DRONE.above * scale, z });

/** The z of the rack's front edge: the nearest shelf's z, plus half a bay (the bays' depth less the shelves' span). */
const rackFrontZ = () => {
  const zs = Array.from({ length: SHELF_SIZE }, (_, i) => rackSpot(i).z);
  const nearest = Math.max(...zs);
  return nearest + (rackDepth() - (nearest - Math.min(...zs))) / 2;
};
const RACK_FRONT_Z = rackFrontZ();

/**
 * KJC-TSK-1894, in front of the warehouse's wall so the rack never hides it (it stood right of the wall,
 * behind the slabs from the camera). Where the drone rests: its pad on the floor, centred on the wall.
 */
export const craneParkAt = () => ({
  x: rackX(),
  y: DOCK_ABOVE,
  z: RACK_FRONT_Z + DRONE.padGap + PAD.radius,
});

const FETCH_FLY = 0.6;
const RETURN_RISE = 0.4;
const aloft = (pose) => droneOver({ ...pose, y: CRANE.top });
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
  if (t < fetch + CRANE_MS) return { ...droneOver(loadAt(trip, now)), carrying: true };
  return { ...returnAt(trip.to, park, (t - fetch - CRANE_MS) / RETURN_MS), carrying: false };
}

/** Fetch: park to aloft over `from` in the first 60 %, then down to the drone's height over it. */
function fetchAt(from, park, k) {
  if (k < FETCH_FLY) return between(park, aloft(from), smooth(k / FETCH_FLY));
  return between(aloft(from), droneOver(from), smooth((k - FETCH_FLY) / (1 - FETCH_FLY)));
}

/** Return: up from over `to` in the first 40 %, then straight to the park. */
function returnAt(to, park, k) {
  if (k < RETURN_RISE) return between(droneOver(to), aloft(to), smooth(k / RETURN_RISE));
  return between(aloft(to), park, smooth((k - RETURN_RISE) / (1 - RETURN_RISE)));
}
