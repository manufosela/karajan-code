// KJC-TSK-1860 (the maintainer, 2026-11-30): "mira cómo se ve el revisor", behind two cards, and "las
// letras del bloque se tapan. Las cards deberían estar más adelante". A lane's cards stand at the front
// of its pad, where they hide nobody, and its name is painted past the pad, which hid half of it.
import { describe, expect, it } from 'vitest';

import { BENCH_NOTE, NOTE_GAP, benchSpots } from '../public/stage/bench-notes-layout.js';
import { CAMERA } from '../public/stage/camera-fit.js';
import { BELT } from '../public/stage/conveyor.js';
import { deskParts } from '../public/stage/desk-layout.js';
import { NAMEPLATE, WORKSHOP } from '../public/stage/hall-sizes.js';
import { ROW_STEP } from '../public/stage/layout.js';
import { NOTE } from '../public/stage/wall-drone.js';
import { SEATS, spotOf } from '../public/stage/workers.js';
import { laneAtPoint } from '../public/stage/workshop-info.js';

const ROBOT = 0.45; // half a robot's width at the crew's scale, and some air
const WIDTH = NOTE.height * 1.6 * BENCH_NOTE.size;
const HALF = (NOTE.height * BENCH_NOTE.size) / 2;
const notes = (n) => benchSpots(Array.from({ length: n }, (_, i) => ({ id: `HU-${i}`, lane: 'a', status: 'running' })), () => 0, new Set(), () => 0);

describe('the cards of a lane', () => {
  it('stand at the front of its pad, on it, one beside another', () => {
    for (const n of [1, 2, 3, 5]) {
      const xs = notes(n).map((s) => s.x);
      for (const [i, x] of xs.slice(1).entries()) expect(x - xs[i]).toBeCloseTo(NOTE_GAP);
      expect(Math.max(...xs) + WIDTH / 2).toBeLessThanOrEqual(WORKSHOP.width / 2);
      expect(Math.min(...xs) - WIDTH / 2).toBeGreaterThan(-WORKSHOP.width / 2);
      for (const { z } of notes(n)) expect(z + HALF * Math.sin(-BENCH_NOTE.tilt)).toBeLessThanOrEqual(WORKSHOP.depth / 2);
    }
    expect(BENCH_NOTE.y - HALF * Math.cos(BENCH_NOTE.tilt)).toBeGreaterThan(0.04); // over the pad
  });

  it('hide no agent, no desk and no belt from the camera', () => {
    const [{ z }] = notes(1);
    const top = { y: BENCH_NOTE.y + HALF * Math.cos(BENCH_NOTE.tilt), z: z - HALF * Math.sin(-BENCH_NOTE.tilt) };
    const hidden = top.z - top.y / Math.tan((CAMERA.elevation * Math.PI) / 180);
    const fronts = [
      ...SEATS.map((_, seat) => spotOf('host', 0, seat, 0).z + ROBOT),
      ...deskParts().map((d) => d.z + (d.width / 2) * Math.abs(Math.sin(d.yaw)) + (d.depth / 2) * Math.abs(Math.cos(d.yaw))),
      BELT.z + 0.21,
    ];
    expect(hidden).toBeGreaterThan(Math.max(...fronts));
  });

  it('start at the right, clear of the subagents of the lane\'s first host', () => {
    const subagents = [0, 1, 2, 3].map((slot) => spotOf('subagent', 0, slot, 0).x);
    expect(Math.min(...notes(3).map((s) => s.x)) - WIDTH / 2).toBeGreaterThan(Math.max(...subagents) + ROBOT * 0.6);
    expect(notes(1)[0].x).toBe(notes(3).at(-1).x);
  });
});

describe('the name of a lane', () => {
  // The plate's canvas is 150 px deep: the name's letters start at 22 px, the status line's end at 136 px.
  const at = (px) => NAMEPLATE.z - NAMEPLATE.depth / 2 + (px / 150) * NAMEPLATE.depth;

  it('starts past the pad, which would hide it, and ends before the next row\'s pad', () => {
    expect(at(0)).toBeGreaterThanOrEqual(WORKSHOP.depth / 2 - 1e-9); // the whole plate
    expect(at(22)).toBeGreaterThan(WORKSHOP.depth / 2 + 0.05);
    expect(at(136)).toBeLessThan(ROW_STEP - WORKSHOP.depth / 2 - 0.5);
  });

  it('answers the pointer whole, as its workshop', () => {
    expect(laneAtPoint({ x: 0, z: at(136) }, ['a'], () => 0, () => 0)).toBe('a');
    expect(laneAtPoint({ x: 0, z: ROW_STEP - WORKSHOP.depth / 2 }, ['a'], () => 0, () => 0)).toBeNull();
  });
});
