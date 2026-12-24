import { describe, expect, it, vi } from 'vitest';

import * as THREE from '../public/stage/three-stage.min.js';
import { createFloater } from '../public/stage/floating.js';
import { createGentle } from '../public/stage/gentle.js';

const robot = () => ({ root: new THREE.Group(), hover: new THREE.Group(), pose: vi.fn() });
const pose = (overrides = {}) => ({ yaw: 0, L: [0, 0], R: [0, 0], doing: 'wait', moving: false, ...overrides });

describe('floating robot motion', () => {
  it('draws the yaw and arms settled by its gentle mover', () => {
    const floater = createFloater({ still: false });
    const gentle = createGentle();
    const bot = robot();
    const frames = [
      [pose({ yaw: 3 }), 0],
      [pose({ yaw: -3, L: [1, 0.5], R: [0.7, 1], doing: 'work' }), 20],
      [pose({ yaw: -3, L: [1, 0.5], R: [0.7, 1], doing: 'work' }), 170],
    ];
    for (const [asked, now] of frames) {
      const expected = gentle.settle(asked, now);
      bot.pose.mockClear();
      floater.draw(bot, asked, now);
      expect(bot.root.rotation.y).toBeCloseTo(expected.yaw);
      expect(bot.pose).toHaveBeenCalledWith('L', ...expected.L);
      expect(bot.pose).toHaveBeenCalledWith('R', ...expected.R);
    }
  });

  it('does not pose an omitted arm, including across a gesture change', () => {
    const floater = createFloater({});
    const bot = robot();
    floater.draw(bot, pose(), 0);
    bot.pose.mockClear();
    floater.draw(bot, { yaw: 1, L: [0.4, 0.8], doing: 'type', moving: false }, 20);
    expect(bot.pose).toHaveBeenCalledWith('L', expect.any(Number), expect.any(Number));
    expect(bot.pose.mock.calls.some(([arm]) => arm === 'R')).toBe(false);
  });

  it('leans gradually over 300 ms, returns to rest and never hops', () => {
    const floater = createFloater({});
    const bot = robot();
    floater.draw(bot, pose(), 0);
    const leaning = [];
    for (const now of [10, 85, 160, 235, 310]) {
      floater.draw(bot, pose({ moving: true }), now);
      leaning.push(bot.hover.rotation.x);
      expect(bot.hover.position.y).toBeCloseTo(0.1);
    }
    expect(leaning[0]).toBeLessThan(0.12);
    expect(leaning.every((value, i) => value >= 0 && value <= 0.12 + 1e-8 && (!i || value >= leaning[i - 1]))).toBe(true);
    expect(leaning.at(-1)).toBeCloseTo(0.12);
    floater.draw(bot, pose(), 320);
    floater.draw(bot, pose(), 470);
    expect(bot.hover.rotation.x).toBeGreaterThan(0);
    expect(bot.hover.rotation.x).toBeLessThan(0.12);
    floater.draw(bot, pose(), 620);
    expect(bot.hover.rotation.x).toBeCloseTo(0);
    expect(bot.hover.position.y).toBeCloseTo(0.1);
  });

  it.each(['fresh', 'still', 'gap'])('snaps yaw, arms and lean for %s', (reason) => {
    const floater = createFloater({ still: reason === 'still' });
    const bot = robot();
    floater.draw(bot, pose(), 0);
    const asked = pose({ yaw: 2, L: [1, 0.5], R: [0.7, 1], doing: 'work', moving: true, fresh: reason === 'fresh' });
    bot.pose.mockClear();
    floater.draw(bot, asked, reason === 'gap' ? 401 : 20);
    expect(bot.root.rotation.y).toBeCloseTo(asked.yaw);
    expect(bot.hover.rotation.x).toBeCloseTo(0.12);
    expect(bot.hover.position.y).toBeCloseTo(0.1);
    expect(bot.pose).toHaveBeenCalledWith('L', ...asked.L);
    expect(bot.pose).toHaveBeenCalledWith('R', ...asked.R);
  });
});
