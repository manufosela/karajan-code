// KJC-TSK-2037: the agents move gently. `glide` shapes a walk's speed; `createGentle`
// settles a robot's yaw and arms frame by frame, so no turn or gesture jumps.
// Pure: no three, no clock.
const SPEED_UP = 0.15;
const TURN_TAU_MS = 130;
const BLEND_MS = 300;
const GAP_MS = 400;

/** The share of a walk's way covered at `k` (0..1 of its time): a trapezoid of speed. */
export function glide(k) {
  const x = Math.min(1, Math.max(0, k));
  const a = SPEED_UP;
  if (x < a) return (x * x) / (2 * a * (1 - a));
  if (x > 1 - a) return 1 - glide(1 - x);
  return (x - a / 2) / (1 - a);
}

const smooth = (k) => k * k * (3 - 2 * k);
const wrap = (angle) => Math.atan2(Math.sin(angle), Math.cos(angle));
const mix = (from, to, k) => from.map((value, i) => value + (to[i] - value) * k);

/**
 * One mover per robot: `settle({ yaw, L, R, doing }, now)` answers the pose to draw at `now` (ms).
 * `still` (reduced motion: one frame per event, no loop to finish a turn): the asked pose as it is.
 */
export function createGentle({ still = false } = {}) {
  // What it drew last: when, which way it faced, both arms and the gesture they made. And, while
  // the arms move to a new gesture, where they left from and when they left.
  let last = null;
  let blend = null;
  const settle = (asked, now) => {
    if (still || !last || now - last.at > GAP_MS || now < last.at) {
      blend = null;
      last = { at: now, yaw: asked.yaw, L: asked.L, R: asked.R, doing: asked.doing, ...(asked.legs && { legs: asked.legs }) };
      return { ...last };
    }
    const yaw = last.yaw + wrap(asked.yaw - last.yaw) * (1 - Math.exp(-(now - last.at) / TURN_TAU_MS));
    if (asked.doing !== last.doing) blend = { from: { L: last.L, R: last.R, legs: last.legs }, since: now };
    let { L, R, legs } = asked;
    if (blend) {
      const k = (now - blend.since) / BLEND_MS;
      if (k >= 1) blend = null;
      else {
        L = mix(blend.from.L, asked.L, smooth(k));
        R = mix(blend.from.R, asked.R, smooth(k));
        if (legs && blend.from.legs) legs = mix(blend.from.legs, legs, smooth(k));
      }
    }
    last = { at: now, yaw, L, R, doing: asked.doing, ...(legs && { legs }) };
    return { ...last };
  };
  return { settle };
}
