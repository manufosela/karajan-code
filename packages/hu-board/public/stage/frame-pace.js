// KJC-TSK-1893 (the maintainer, 2026-12-06): the factory spends far less CPU. It draws at a pace
// (30 frames a second while something moves, about 6 at rest, none in a hidden tab), redoes its
// shadows at their own pace and renders at no more than 1.5 times the screen. Pure: no DOM, no THREE.
import { MARK_MS } from './marks.js';

/** Frames a second while an event, the pointer or the camera moves something. */
export const BUSY_FPS = 30;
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
const FRAME_SLACK_MS = 2;

/** A pacer: `wake` opens a busy window, `due` says whether this screen tick should draw a frame. */
export function createPacer() {
  let busyUntil = -Infinity;
  let last = -Infinity;
  return {
    /** Keeps the busy pace until `now + ms`; a shorter wake never cuts a longer window. */
    wake(now, ms) {
      busyUntil = Math.max(busyUntil, now + ms);
    },
    /** True when a frame is due at `now`; never while the tab is hidden. */
    due(now, hidden) {
      if (hidden) return false;
      const gap = 1000 / (now < busyUntil ? BUSY_FPS : IDLE_FPS);
      if (now - last < gap - FRAME_SLACK_MS) return false;
      last = now;
      return true;
    },
  };
}

/** True when the shadows, last redone at `last`, are due again at `now`. */
export const shadowDue = (last, now) => now - last >= SHADOW_EVERY_MS;
