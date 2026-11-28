// KJC-TSK-1843 (the maintainer, 2026-11-28): while the Sentinel checks a host's tool call it shines
// a watch beam from its post to that host; on a denial the beam turns red and stays while it
// answers. Pure: sentinel-beam-mesh.js draws what this says.
import { SENTINEL_POST } from './layout.js';
import { DESCENT_MS, STAY_MS } from './sentinel-watch.js';
import { spotOf } from './workers.js';

/** How long the watch beam shines for each call the Sentinel checks. */
export const BEAM_MS = 900;

const ANSWER_MS = 2 * DESCENT_MS + STAY_MS;
const EYES_LIFT = 0.6;
const HOST_Y = 0.8;

const eyes = () => ({ x: SENTINEL_POST.x, y: SENTINEL_POST.height + EYES_LIFT, z: SENTINEL_POST.z });

/** The host's place at its `seat` of the bench of `lane`'s workshop, where the beam lands. */
function hostOf(lane, seat, xOf, zOf) {
  const spot = spotOf('host', xOf(lane), seat ?? 0, zOf(lane));
  return { x: spot.x, y: HOST_Y, z: spot.z };
}

const answering = (watch, now) => watch.stop !== undefined && now - watch.stop.at >= 0 && now - watch.stop.at < ANSWER_MS;

/**
 * The beam at `now`: from the Sentinel's eyes to the host it checks, or null with nothing to show.
 * KJC-TSK-1843 (#5091): `seatOf(sid)` gives the checked session's seat (two hosts in a lane differ).
 */
export function beamAt(watch, now, xOf, zOf, seatOf = () => undefined) {
  if (answering(watch, now)) return { from: eyes(), to: hostOf(watch.stop.lane, seatOf(watch.stop.sid), xOf, zOf), tone: 'deny', strength: 1 };
  if (watch.checked === undefined || !watch.lane) return null;
  const t = now - watch.checked;
  if (t < 0 || t >= BEAM_MS) return null;
  return { from: eyes(), to: hostOf(watch.lane, seatOf(watch.sid), xOf, zOf), tone: 'watch', strength: Math.sin((Math.PI * t) / BEAM_MS) };
}
