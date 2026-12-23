import { describe, expect, it } from 'vitest';

import { createGentle, glide } from '../public/stage/gentle.js';
import { BUD_MS, HOST_WALK_MS, READER, TURN_MS, WALK_MS, hostAt, spotOf, withActivity, workerAt } from '../public/stage/workers.js';

const pose = (yaw = 0, L = [0, 0], R = [0, 0], doing = 'wait') => ({ yaw, L, R, doing });
const event = (role, phase, extra = {}) => ({ type: 'agent-activity', agent: 'claude', role, phase, lane: 'main', ...extra });
const between = (from, to, k) => ({ x: from.x + (to.x - from.x) * k, z: from.z + (to.z - from.z) * k });
const turn = (step, end) => {
  const mover = createGentle();
  mover.settle(pose(3), 0);
  mover.settle(pose(-3), 1);
  for (let t = step; t < end; t += step) mover.settle(pose(-3), 1 + t);
  return mover.settle(pose(-3), 1 + end).yaw;
};

describe('gentle walks', () => {
  it('clamps, never reverses, eases both ends and has constant speed through the middle', () => {
    expect([glide(-1), glide(0), glide(0.5), glide(1), glide(2)]).toEqual([0, 0, 0.5, 1, 1]);
    expect(glide(0.05)).toBeLessThan(0.02);
    expect(glide(0.95)).toBeGreaterThan(0.98);
    const samples = Array.from({ length: 101 }, (_, i) => glide(i / 100));
    expect(samples.every((value, i) => i === 0 || value >= samples[i - 1])).toBe(true);
    const increments = Array.from({ length: 6 }, (_, i) => glide(0.3 + i * 0.1) - glide(0.2 + i * 0.1));
    expect(Math.max(...increments) - Math.min(...increments)).toBeLessThan(1e-8);
  });

  it('eases the host route in both directions while preserving its handovers', () => {
    const way = [{ x: 0, z: 0 }, { x: 10, z: 0 }];
    const worker = { since: 0 };
    for (const k of [0.05, 0.2, 0.5, 0.8, 0.95]) {
      expect(hostAt(worker, BUD_MS + k * HOST_WALK_MS, way[1], way).x).toBeCloseTo(10 * glide(k));
      expect(hostAt({ ...worker, leftAt: 10000 }, 10000 + k * HOST_WALK_MS, way[1], way).x).toBeCloseTo(10 * (1 - glide(k)));
    }
    expect(hostAt(worker, BUD_MS + HOST_WALK_MS, way[1], way)).toMatchObject({ ...way[1], walking: false });
    expect(hostAt({ ...worker, leftAt: 10000 }, 10000 + HOST_WALK_MS, way[1], way)).toMatchObject({ ...way[0], walking: false });
  });

  it('eases a subagent coming from and returning to its host', () => {
    const [worker] = withActivity([], event('subagent', 'start', { id: 'a' }), 0);
    const from = spotOf('host');
    const to = spotOf('subagent', 0, worker.slot);
    for (const k of [0.05, 0.2, 0.8, 0.95]) {
      expect(workerAt(worker, k * WALK_MS)).toMatchObject(between(from, to, glide(k)));
      expect(workerAt({ ...worker, leftAt: 10000 }, 10000 + k * WALK_MS)).toMatchObject(between(to, from, glide(k)));
    }
    expect(workerAt(worker, WALK_MS)).toMatchObject({ ...to, walking: false });
    expect(workerAt({ ...worker, leftAt: 10000 }, 10000 + WALK_MS)).toBeNull();
  });

  it('eases both legs of a host detour and arrives at atril and the desk on time', () => {
    let workers = withActivity([], event('host', 'start', { id: 's' }), 0);
    workers = withActivity(workers, event('host', 'start', { skills: ['tdd'] }), 10000);
    const worker = workers[0];
    const desk = spotOf('host', 0, worker.slot);
    for (const k of [0.05, 0.2, 0.8, 0.95]) {
      expect(workerAt(worker, 10000 + k * WALK_MS)).toMatchObject(between(desk, READER, glide(k)));
      expect(workerAt(worker, 10000 + WALK_MS + TURN_MS + k * WALK_MS)).toMatchObject(between(READER, desk, glide(k)));
    }
    expect(workerAt(worker, 10000 + WALK_MS)).toMatchObject({ ...READER, reading: true });
    expect(workerAt(worker, 10000 + 2 * WALK_MS + TURN_MS)).toMatchObject({ ...desk, walking: false });
  });

  it('eases both incoming legs when an agent reads skills on its way to work', () => {
    const [worker] = withActivity([], event('coder', 'start', { skills: ['tdd'] }), 0);
    const door = workerAt(worker, 0);
    const desk = spotOf('coder', 0, worker.slot);
    for (const k of [0.05, 0.2, 0.8, 0.95]) {
      expect(workerAt(worker, BUD_MS + k * WALK_MS)).toMatchObject(between(door, READER, glide(k)));
      expect(workerAt(worker, BUD_MS + WALK_MS + TURN_MS + k * WALK_MS)).toMatchObject(between(READER, desk, glide(k)));
    }
    expect(workerAt(worker, BUD_MS + WALK_MS)).toMatchObject({ ...READER, reading: true });
    expect(workerAt(worker, BUD_MS + 2 * WALK_MS + TURN_MS)).toMatchObject({ ...desk, walking: false });
  });
});

describe('gentle poses', () => {
  it('draws the requested pose immediately with reduced motion', () => {
    const mover = createGentle({ still: true });
    mover.settle(pose(3, [0, 0], [0, 0], 'type'), 0);
    const asked = pose(-3, [1, 2], [-2, 1], 'wait');
    expect(mover.settle(asked, 20)).toMatchObject(asked);
  });

  it('uses the requested pose immediately for the first frame and after a gap over 400 ms', () => {
    const mover = createGentle();
    const first = pose(3, [0.2, 1], [-0.4, 0.7], 'read');
    const next = pose(-2, [1, 2], [-1, 1], 'type');
    expect(mover.settle(first, 0)).toMatchObject(first);
    expect(mover.settle(next, 401)).toMatchObject(next);
  });

  it('turns the shortest way, without overshoot, and converges independently of frame rate', () => {
    const mover = createGentle();
    mover.settle(pose(3), 0);
    mover.settle(pose(-3), 1);
    const angles = [];
    for (let t = 20; t <= 700; t += 20) angles.push(mover.settle(pose(-3), 1 + t).yaw);
    const progress = angles.map((angle) => ((angle - 3) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI));
    const distance = 2 * Math.PI - 6;
    expect(progress.every((p, i) => p <= distance + 1e-8 && (i === 0 || p >= progress[i - 1] - 1e-8))).toBe(true);
    expect(turn(20, 150)).toSatisfy((yaw) => ((yaw - 3 + 2 * Math.PI) % (2 * Math.PI)) >= distance / 2);
    expect(Math.abs(Math.atan2(Math.sin(angles.at(-1) + 3), Math.cos(angles.at(-1) + 3)))).toBeLessThan(0.02);
    const turns = [20, 50, 166].map((step) => turn(step, 300));
    expect(Math.max(...turns) - Math.min(...turns)).toBeLessThan(0.02);
  });

  it('moves arms from the last drawn pose over 300 ms, then preserves changing typing strokes', () => {
    const mover = createGentle();
    mover.settle(pose(0, [0, 0], [0, 0], 'wait'), 0);
    const target = pose(0, [2.5, 2.5], [-2.5, -2.5], 'type');
    const frames = [mover.settle(target, 1)];
    for (let t = 20; t <= 300; t += 20) frames.push(mover.settle(target, 1 + t));
    const steps = frames.slice(1).flatMap((frame, i) => ['L', 'R'].flatMap((side) => frame[side].map((value, j) => Math.abs(value - frames[i][side][j]))));
    expect(Math.max(...steps)).toBeLessThanOrEqual(0.35);
    expect(frames.at(-1)).toMatchObject(target);
    const stroke = pose(0, [2.5, 2.3], [-2.5, -2.4], 'type');
    expect(mover.settle(stroke, 321)).toMatchObject(stroke);
  });
});
