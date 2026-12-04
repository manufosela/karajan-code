// KJC-TSK-1817 (ADR "kj stage en una línea", accepted 2026-11-27): the hall goes in one line, left to
// right, nothing behind anything: booth, Karajan's team, his pieces, the agents' desks, the task wall,
// the release table with its counter and kaWATCHan, the mailbox, the warehouse and its crane.
import { describe, expect, it } from 'vitest';

import { LINE, LINE_ORDER, lineCentre, lineGroups, lineWidth } from '../public/stage/line-layout.js';
import { ROW_POSTS, WORKSHOP } from '../public/stage/layout.js';

const COUNTS = [1, 2, 4, 7, 12];

describe('the one-line hall', () => {
  it('keeps the order the maintainer gave', () => {
    expect(LINE_ORDER).toEqual(['booth', 'team', 'pieces', 'lanes', 'wall', 'release', 'mailbox', 'warehouse']);
    for (const n of COUNTS) expect(lineGroups(n).map((g) => g.id)).toEqual(LINE_ORDER);
  });

  // KJC-TSK-1842: two rows; stage-line-rows.test.js checks the back row's order.
  it('gives each group its own stretch, the warehouse last of all', () => {
    for (const n of COUNTS) {
      const groups = lineGroups(n);
      for (const g of groups) expect(g.to).toBeGreaterThan(g.from);
      // KJC-TSK-1861: the warehouse starts where the back row ends.
      expect(groups.at(-1).from).toBeCloseTo(groups.find((g) => g.id === 'mailbox').to);
    }
  });

  it('never moves a lane: the lanes start at the same x whatever their number, a workshop apart', () => {
    const lanes = (n) => lineGroups(n).find((g) => g.id === 'lanes');
    for (const n of COUNTS) {
      expect(lanes(n).from).toBe(lanes(1).from);
      // KJC-TSK-1842: two workshops wide at most.
      expect(lanes(n).to - lanes(n).from).toBeCloseTo(Math.min(n, 2) * (WORKSHOP.width + WORKSHOP.gap));
    }
  });

  it('has room for every piece of Karajan, a post apart', () => {
    const pieces = lineGroups(1).find((g) => g.id === 'pieces');
    // KJC-TSK-1869, 1875: TDD and Sonar have no post; their lights are in each workshop.
    expect(pieces.to - pieces.from).toBeGreaterThan(ROW_POSTS.length * 1);
  });

  it('measures the line and finds its middle, for the camera', () => {
    for (const n of COUNTS) {
      const groups = lineGroups(n);
      const end = Math.max(...groups.map((g) => g.to)); // KJC-TSK-1857: the warehouse no longer ends the line
      expect(lineWidth(n)).toBeCloseTo(end - groups[0].from);
      expect(lineCentre(n)).toBeCloseTo((end + groups[0].from) / 2);
      if (n > 1) expect(lineWidth(n)).toBeGreaterThanOrEqual(lineWidth(n - 1)); // KJC-TSK-1842: the back row may be the longer
    }
  });

  it('stands on one row, in front of the hall', () => {
    expect(Number.isFinite(LINE.z)).toBe(true);
    expect(LINE.aisleZ).toBeGreaterThan(LINE.z);
  });
});
