// KJC-TSK-1874 (the maintainer, 2026-12-04): like the Sentinel's beam, in another colour. From the lookout
// (KJC-TSK-1873) the Ledger and the Steward shine a beam of their own colour to the workshop of the lane they
// act on, ending green or red by the result. Pure: sentinel-beam-mesh.js draws what this says.
import { lookoutAt } from './layout.js';

/** How long a lookout beam lasts, in ms. */
export const LOOKOUT_BEAM_MS = 2400;
/** Each piece's own colour, as its plinth. */
export const LOOKOUT_COLOURS = { ledger: 0xe8b04b, steward: 0xb07cd8 };
/** The colour the beam ends in, by the result. */
export const RESULT_COLOURS = { approve: 0x2fd27a, refuse: 0xe0484f };

const EYES_ABOVE = 0.6;
const WORKSHOP_Y = 0.3;
const STEWARD_RESULTS = new Set(['pass', 'refuse']);

const beamOf = (piece, event, now, refused) => ({ piece, lane: event.lane ?? 'main', at: now, tone: refused ? 'refuse' : 'approve' });

/** The beams with the one `event` starts, or `beams` itself when it starts none. */
export function withLookoutBeam(beams, event, now) {
  if (event?.type === 'ledger-seal') return { ...beams, ledger: beamOf('ledger', event, now, event.decision === 'deny') };
  if (event?.type === 'method-check' && event.piece === 'steward' && STEWARD_RESULTS.has(event.outcome)) {
    return { ...beams, steward: beamOf('steward', event, now, event.outcome === 'refuse') };
  }
  return beams;
}

/** The beam at `now`: from the piece's eyes on the lookout to the lane's workshop, or null with nothing to show. */
export function lookoutBeamAt(beam, now, xOf, zOf) {
  if (!beam) return null;
  const t = now - beam.at;
  if (t < 0 || t >= LOOKOUT_BEAM_MS) return null;
  const spot = lookoutAt(beam.piece);
  return {
    from: { x: spot.x, y: spot.height + EYES_ABOVE, z: spot.z },
    to: { x: xOf(beam.lane), y: WORKSHOP_Y, z: zOf(beam.lane) },
    color: t < LOOKOUT_BEAM_MS / 2 ? LOOKOUT_COLOURS[beam.piece] : RESULT_COLOURS[beam.tone],
    strength: Math.sin((Math.PI * t) / LOOKOUT_BEAM_MS),
  };
}
