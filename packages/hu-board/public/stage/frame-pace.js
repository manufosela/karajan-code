// KJC-TSK-1893 (the maintainer, 2026-12-06): the factory spends far less CPU. It draws at a pace
// (30 frames a second inside a wake window or while something travels, 20 while somebody is in the
// factory gesturing, about 6 when nobody is, none in a hidden tab), redoes its shadows at their own pace
// and renders at no more than 1.5 times the screen. KJC-TSK-2035: one frame costs a third of what it did
// when the 6 were chosen, so 20 while somebody is at work costs the CPU the maintainer accepted then, and
// the robots no longer stutter between events. Pure: no DOM, no THREE.
import { MARK_MS } from './marks.js';

/** Frames a second while an event, the pointer or the camera moves something. */
export const BUSY_FPS = 30;
/** Frames a second while somebody gestures in the factory without travelling. */
export const GESTURE_FPS = 20;
/** Frames a second at rest (the background loops keep playing, slower). */
export const IDLE_FPS = 6;
/** The soft shadows are redone at most this often, in milliseconds. */
export const SHADOW_EVERY_MS = 100;
/** The renderer never draws above this multiple of the screen's resolution. */
export const MAX_PIXEL_RATIO = 1.5;
/** How long the pointer, the wheel or the camera's glide keep the busy pace, in milliseconds. */
export const INPUT_BUSY_MS = 1000;
/** How long an event keeps the busy pace: its mark plus a margin, in milliseconds. */
export const EVENT_BUSY_MS = MARK_MS + 2000;

// A screen tick lands a hair early; without this slack 30 fps would fall to 20 on a 60 Hz screen.
// 1 ms is enough for 30 and 20 on 60, 120 and 144 Hz; with 2 ms seven 144 Hz ticks (48.6 ms) would pass 20.
const FRAME_SLACK_MS = 1;

/** A pacer: `wake` opens a busy window, `due` says whether this screen tick should draw a frame. */
export function createPacer() {
  let busyUntil = -Infinity;
  let last = -Infinity;
  let motion = null;
  const fpsAt = (now) => {
    if (now < busyUntil || motion === 'travel') return BUSY_FPS;
    return motion === 'gesture' ? GESTURE_FPS : IDLE_FPS;
  };
  return {
    /** Tells the last motion of the factory: 'travel', 'gesture' or null (see motionOf). */
    moves(next) {
      motion = next;
    },
    /** Keeps the busy pace until `now + ms`; a shorter wake never cuts a longer window. */
    wake(now, ms) {
      busyUntil = Math.max(busyUntil, now + ms);
    },
    /** True when a frame is due at `now`; never while the tab is hidden. */
    due(now, hidden) {
      if (hidden) return false;
      const gap = 1000 / fpsAt(now);
      if (now - last < gap - FRAME_SLACK_MS) return false;
      last = now;
      return true;
    },
  };
}

/**
 * What the factory is doing: 'travel' (something flies, walks or teleports), 'gesture' (robots in place) or null.
 * A body `atPost` that neither walks nor teleports is not somebody gesturing: kaRAGan always stands at its post,
 * still, so counting it would draw 20 frames a second, not 6, with nobody at work.
 */
export function motionOf({ bodies, flying }) {
  if (flying || bodies.some((body) => body.walking || (body.size ?? 1) < 1)) return 'travel';
  return bodies.some((body) => !body.atPost) ? 'gesture' : null;
}

/** True when the shadows, last redone at `last`, are due again at `now`. */
export const shadowDue = (last, now) => now - last >= SHADOW_EVERY_MS;
