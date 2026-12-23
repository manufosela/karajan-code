// KJC-TSK-1893 (the maintainer, 2026-12-06): the factory spends far less CPU. It draws at most
// 30 frames a second while an event, the pointer or the camera moves something, about 6 at rest
// (only the background loops play), none while the tab is hidden; shadows at most 10 times a
// second; at most 1.5 times the screen's resolution.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { MARK_MS } from '../public/stage/marks.js';
import * as pace from '../public/stage/frame-pace.js';
import {
  BUSY_FPS, EVENT_BUSY_MS, IDLE_FPS, INPUT_BUSY_MS, MAX_PIXEL_RATIO, SHADOW_EVERY_MS, createPacer, shadowDue,
} from '../public/stage/frame-pace.js';

/** How many frames the pacer lets through in `ms`, with the screen ticking `hz` times a second. */
const framesIn = (pacer, { hz, from = 0, ms = 1000, hidden = false }) => {
  let drawn = 0;
  for (let tick = 1; tick * (1000 / hz) <= ms; tick += 1) {
    if (pacer.due(from + tick * (1000 / hz), hidden)) drawn += 1;
  }
  return drawn;
};

describe('the pace', () => {
  it('names the rates the card asks for', () => {
    expect([BUSY_FPS, pace.GESTURE_FPS, IDLE_FPS, SHADOW_EVERY_MS, MAX_PIXEL_RATIO]).toEqual([30, 20, 6, 100, 1.5]);
    expect(EVENT_BUSY_MS).toBe(MARK_MS + 2000);
    expect(INPUT_BUSY_MS).toBe(1000);
  });

  it('classifies flight, walking and teleporting ahead of stationary gestures', () => {
    expect(typeof pace.motionOf).toBe('function');
    for (const [input, expected] of [
      [{ bodies: [], flying: false }, null],
      [{ bodies: [], flying: true }, 'travel'],
      [{ bodies: [{ walking: false }], flying: false }, 'gesture'],
      [{ bodies: [{ walking: false, size: 1 }], flying: false }, 'gesture'],
      [{ bodies: [{ walking: true }], flying: false }, 'travel'],
      [{ bodies: [{ walking: false, size: 0.5 }], flying: false }, 'travel'],
      [{ bodies: [{ walking: false }, { walking: true }], flying: false }, 'travel'],
    ]) expect(pace.motionOf(input)).toBe(expected);
  });

  it('does not count a still robot at its post as a gesture', () => {
    expect(pace.motionOf({ bodies: [{ atPost: true, walking: false }], flying: false })).toBe(null);
  });

  it('counts a robot at its desk beside a still robot at its post', () => {
    expect(pace.motionOf({ bodies: [{ atPost: true, walking: false }, { walking: false }], flying: false })).toBe('gesture');
  });

  it('counts a walking robot at its post as travel', () => {
    expect(pace.motionOf({ bodies: [{ atPost: true, walking: true }], flying: false })).toBe('travel');
  });

  it('paces sustained travel and gestures without a wake on each screen', () => {
    for (const [motion, min, max] of [['travel', 28, 30], ['gesture', 18, 20], [null, 5, 6]]) {
      for (const hz of [60, 120, 144]) {
        const pacer = createPacer();
        expect(typeof pacer.moves).toBe('function');
        pacer.moves(motion);
        const drawn = framesIn(pacer, { hz });
        expect(drawn).toBeGreaterThanOrEqual(min);
        expect(drawn).toBeLessThanOrEqual(max);
      }
    }
  });

  it('keeps a wake at travel pace over gestures or rest, then honors the last motion', () => {
    for (const motion of ['gesture', null]) {
      const pacer = createPacer();
      expect(typeof pacer.moves).toBe('function');
      pacer.wake(0, 1000);
      pacer.moves(motion);
      expect(framesIn(pacer, { hz: 120, ms: 990 })).toBeGreaterThanOrEqual(28);
      const after = framesIn(pacer, { hz: 120, from: 1000 });
      expect(after).toBeGreaterThanOrEqual(motion === 'gesture' ? 18 : 5);
      expect(after).toBeLessThanOrEqual(motion === 'gesture' ? 20 : 6);
    }
  });

  it('never draws hidden frames for any motion', () => {
    for (const motion of ['travel', 'gesture', null]) {
      const pacer = createPacer();
      expect(typeof pacer.moves).toBe('function');
      pacer.moves(motion);
      pacer.wake(0, 5000);
      expect(framesIn(pacer, { hz: 144, hidden: true })).toBe(0);
    }
  });

  it('draws about 6 frames a second at rest, on a 60 Hz and on a 120 Hz screen', () => {
    for (const hz of [60, 120]) {
      const drawn = framesIn(createPacer(), { hz });
      expect(drawn).toBeGreaterThanOrEqual(5);
      expect(drawn).toBeLessThanOrEqual(IDLE_FPS);
    }
  });

  it('draws at most 30 frames a second while something moves, also at 120 Hz', () => {
    for (const hz of [60, 120, 144]) {
      const pacer = createPacer();
      pacer.wake(0, 5000);
      const drawn = framesIn(pacer, { hz });
      expect(drawn).toBeGreaterThanOrEqual(28);
      expect(drawn).toBeLessThanOrEqual(BUSY_FPS);
    }
  });

  it('goes back to rest once the busy window is over, and a later wake keeps the longer one', () => {
    const pacer = createPacer();
    pacer.wake(0, 3000);
    pacer.wake(500, 1000); // shorter than what is already set: it does not cut the window
    expect(framesIn(pacer, { hz: 60, from: 2000 })).toBeGreaterThanOrEqual(28);
    expect(framesIn(pacer, { hz: 60, from: 3000 })).toBeLessThanOrEqual(IDLE_FPS);
  });

  it('draws nothing while the tab is hidden, and catches up with one frame at once on return', () => {
    const pacer = createPacer();
    pacer.wake(0, 60_000);
    expect(framesIn(pacer, { hz: 60, hidden: true, ms: 10_000 })).toBe(0);
    expect(pacer.due(10_005, false)).toBe(true);
    expect(pacer.due(10_010, false)).toBe(false);
  });
});

describe('shadowDue', () => {
  it('lets the shadows be redone at most every 100 ms', () => {
    expect(shadowDue(-Infinity, 0)).toBe(true);
    expect(shadowDue(1000, 1050)).toBe(false);
    expect(shadowDue(1000, 1100)).toBe(true);
  });
});

describe('the factory page', () => {
  const main = readFileSync(new URL('../public/stage/main.js', import.meta.url), 'utf8');
  const loop = main.slice(main.indexOf('const frame = (ms) =>'), main.indexOf('/** KJC-TSK-1452'));

  it('caps the resolution and redoes the shadows by hand, at their own pace', () => {
    expect(main).toMatch(/setPixelRatio\(Math\.min\(devicePixelRatio, MAX_PIXEL_RATIO\)\)/);
    expect(main).not.toMatch(/devicePixelRatio, 2\)/);
    expect(main).toMatch(/shadowMap\.autoUpdate = false/);
    expect(main).toMatch(/shadowDue\(/);
    expect(main).toMatch(/shadowMap\.needsUpdate = true/);
  });

  // Codex, PR #5503: with no motion there is no loop to redo a throttled shadow later.
  it('redoes the shadows on every render when the person asked for no motion', () => {
    expect(main.indexOf("const still = matchMedia('(prefers-reduced-motion: reduce)').matches;")).toBeLessThan(main.indexOf('function buildScene'));
    expect(main.match(/const still = matchMedia/g)).toHaveLength(1);
    expect(main).toMatch(/if \(still \|\| shadowDue\(shadowAt, now\)\)/);
  });

  it('wakes the pace on every event, on the pointer, on the wheel and while the camera glides', () => {
    expect(main).toMatch(/const pacer = createPacer\(\)/);
    expect(main).toMatch(/pacer\.wake\(performance\.now\(\), EVENT_BUSY_MS\)/);
    expect(main).toMatch(/'wheel'/);
    expect(main.match(/pacer\.wake\(/g).length).toBeGreaterThanOrEqual(3);
    expect(main).toMatch(/if \(scene\.glideCamera\(ms\)\)/);
  });

  it('only draws the frames the pace lets through, and none while the tab is hidden', () => {
    expect(loop).toMatch(/pacer\.due\(ms, document\.hidden\)/);
    expect(loop).toMatch(/requestAnimationFrame\(frame\)/);
  });

  it('reports the motion of each played frame to the pacer', () => {
    const play = main.slice(main.indexOf('const play = (ms) =>'), main.indexOf('play(performance.now());'));
    expect(play).toMatch(/live\.frame\(ms\)[\s\S]*pacer\.moves\(live\.motion\(\)\)/);
    expect(main.match(/pacer\.moves\(/g)).toHaveLength(1);
  });

  it('classifies the drawn bodies and flying drones in live motion', () => {
    const live = readFileSync(new URL('../public/stage/live.js', import.meta.url), 'utf8');
    expect(live).toMatch(/motion\(\)\s*\{[\s\S]*?motionOf\(\{\s*bodies,\s*flying\s*:/);
  });

  it('marks kaRAGan at its post from the drawn pose', () => {
    const live = readFileSync(new URL('../public/stage/live.js', import.meta.url), 'utf8');
    expect(live).toMatch(/raganBody\s*=\s*\{[^}]*\batPost\s*:\s*!\s*pose\.away\b/);
  });
});
