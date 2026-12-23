// KJC-TSK-2039: the gait of a walking agent, driven by the way it has covered, not by the clock: a
// robot that goes faster takes quicker steps, one that stops stops mid-stride, a dwarf takes more
// steps for the same distance. Pure: no three, no clock.

/** The way, in a robot's own units, of one whole cycle: each leg steps once, the two legs twice. */
export const CYCLE = 2;
const STRIDE = 0.3; // how far ahead and behind its rest a foot lands
const LIFT = 0.14; // how high a foot rises while it comes back
const SWING = 0.5; // the arm's swing, in radians, when its leg is at the end of its stride
// How much the body rises between steps. The legs go down by as much (agents-floor.js), so the top of
// a leg (0.44) sinks into the waist (0.42) by just this: with more, a gap would open between them.
const BOB = 0.02;

/** A leg at phase `k` (0..1): on the floor while k < 0.5, then in the air coming back ahead. */
function legAt(k) {
  if (k < 0.5) return [STRIDE * (1 - 4 * k), 0];
  const u = 2 * k - 1;
  return [-STRIDE * Math.cos(Math.PI * u), LIFT * Math.sin(Math.PI * u)];
}

/** The phase (0..1) of the left leg after `way`; the right one is half a cycle on. */
const phaseOf = (way) => (((way / CYCLE) % 1) + 1) % 1;

/** What a robot that has covered `way` does: { legs: { L, R }: [forward, lift], arms: { L, R }, bob }. */
export function walkAt(way) {
  const k = phaseOf(way);
  const L = legAt(k);
  const R = legAt((k + 0.5) % 1);
  return {
    legs: { L, R },
    arms: { L: (-SWING * L[0]) / STRIDE, R: (-SWING * R[0]) / STRIDE },
    bob: BOB * Math.abs(Math.sin(2 * Math.PI * k)),
  };
}
