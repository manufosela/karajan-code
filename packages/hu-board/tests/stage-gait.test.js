import { describe, expect, it } from 'vitest';
import { walkAt } from '../public/stage/gait.js';

const samples = () => Array.from({ length: 101 }, (_, i) => walkAt(i * 0.02));

describe('distance driven gait', () => {
  it('repeats after two units and exchanges legs after one', () => {
    for (const way of [0, 0.13, 0.5, 1.24, 1.98]) {
      const a = walkAt(way);
      const repeat = walkAt(way + 2);
      const half = walkAt(way + 1);
      for (const side of ['L', 'R']) {
        a.legs[side].forEach((value, i) => expect(repeat.legs[side][i]).toBeCloseTo(value));
        expect(repeat.arms[side]).toBeCloseTo(a.arms[side]);
      }
      a.legs.L.forEach((value, i) => expect(half.legs.R[i]).toBeCloseTo(value));
      expect(repeat.bob).toBeCloseTo(a.bob);
    }
  });

  it('keeps a foot grounded, moves smoothly and reaches the specified stride and lift', () => {
    const frames = samples();
    const left = frames.map((frame) => frame.legs.L);
    expect(Math.max(...left.map(([forward]) => forward))).toBeCloseTo(0.3, 2);
    expect(Math.min(...left.map(([forward]) => forward))).toBeCloseTo(-0.3, 2);
    expect(Math.max(...left.map(([, lift]) => lift))).toBeCloseTo(0.14, 2);
    for (const [i, frame] of frames.entries()) {
      expect(Math.min(frame.legs.L[1], frame.legs.R[1])).toBeCloseTo(0, 8);
      for (const side of ['L', 'R']) {
        expect(frame.legs[side][1]).toBeGreaterThanOrEqual(0);
        if (i) frame.legs[side].forEach((value, j) => expect(Math.abs(value - frames[i - 1].legs[side][j])).toBeLessThanOrEqual(0.05));
      }
    }
    const floorSteps = left.slice(1).map((leg, i) => [left[i], leg]).filter(([a, b]) => a[1] === 0 && b[1] === 0 && Math.abs(a[0] - b[0]) > 1e-8).map(([a, b]) => b[0] - a[0]);
    expect(floorSteps.length).toBeGreaterThan(10);
    expect(Math.max(...floorSteps) - Math.min(...floorSteps)).toBeLessThan(1e-6);
    expect(Math.max(...floorSteps)).toBeLessThan(0);
  });

  it('swings each arm against its leg and keeps bob within its grounded limits', () => {
    const frames = samples();
    for (const frame of frames) {
      expect(frame.bob).toBeGreaterThanOrEqual(0);
      expect(frame.bob).toBeLessThanOrEqual(0.05);
      for (const side of ['L', 'R']) {
        expect(Math.abs(frame.arms[side])).toBeLessThanOrEqual(0.5 + 1e-8);
        expect(frame.arms[side] * frame.legs[side][0]).toBeLessThanOrEqual(1e-8);
      }
      if (['L', 'R'].every((side) => Math.abs(Math.abs(frame.legs[side][0]) - 0.3) < 1e-7)) expect(frame.bob).toBeCloseTo(0);
    }
    expect(Math.max(...frames.map((frame) => Math.abs(frame.arms.L)))).toBeCloseTo(0.5, 2);
  });
});
