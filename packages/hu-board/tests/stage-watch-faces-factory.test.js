// KJC-TSK-1877 (asked by the maintainer on 2026-12-05): "Karawatchan no se porque mira fuera del
// tablero, no se que vigila" and "que mire a la fabrica, cuando tenga que vigilar algo que mire a ello,
// sea a la version o a los bloques". At rest kaWATCHan faces the workshops; on a release it still
// turns to the version counter it switches.
import { describe, expect, it } from 'vitest';

import { versionAt, watchAt } from '../public/stage/layout.js';
import { lineGroups } from '../public/stage/line-layout.js';
import { WORKSHOP } from '../public/stage/hall-sizes.js';
import { watcherAt } from '../public/stage/drone.js';

/** How well yaw `yaw` at `from` points at `to`: 1 straight at it, -1 straight away. */
const aim = (from, yaw, to) => {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  return (Math.sin(yaw) * dx + Math.cos(yaw) * dz) / Math.hypot(dx, dz);
};

/** The middle of the workshops for `n` lanes, on their first row. */
const factory = (n) => {
  const lanes = lineGroups(n).find((g) => g.id === 'lanes');
  return { x: (lanes.from + lanes.to) / 2, z: WORKSHOP.z };
};

describe('kaWATCHan at rest', () => {
  it('faces the middle of the workshops, for any number of lanes', () => {
    for (const n of [1, 2, 4, 7, 12]) {
      const watch = watchAt(n);
      expect(aim(watch, watch.yaw, factory(n))).toBeGreaterThan(0.99);
    }
  });

  it('keeps that look when no release moves it', () => {
    const pose = watcherAt(null, 1000, 3);
    expect(pose.walking).toBe(false);
    expect(pose.yaw).toBeCloseTo(watchAt(3).yaw);
  });
});

describe('kaWATCHan on a release', () => {
  it('still faces the version counter while it switches it', () => {
    const flight = { start: 0 };
    const facing = [];
    for (let now = 0; now < 30000; now += 50) {
      const pose = watcherAt(flight, now, 2);
      if (!pose.walking && Math.hypot(pose.x - watchAt(2).x, pose.z - watchAt(2).z) > 0.1) facing.push(pose);
    }
    expect(facing.length).toBeGreaterThan(0);
    for (const pose of facing) expect(aim(pose, pose.yaw, versionAt(2))).toBeGreaterThan(0.99);
  });
});
