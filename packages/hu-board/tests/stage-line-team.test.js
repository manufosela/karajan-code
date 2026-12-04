// KJC-TSK-1827 (ADR "kj stage en una línea", accepted 2026-11-27): the booth, Karajan's team and all
// his pieces stand on the line, left to right in that order, left of the lanes, on one row: nothing
// behind anything. The lanes keep their place: the line is anchored at the left edge of the hall's
// first column of workshops, and grows leftwards from there.
import { describe, expect, it } from 'vitest';

import { LINE, lineGroups } from '../public/stage/line-layout.js';
import { BOOTH, CONSOLE, CREW, LOOKOUT_PIECES, POST, ROW_POSTS, SENTINEL_POST, STAND, WORKSHOP, lookoutAt, postX, workshopX } from '../public/stage/layout.js';

const groups = lineGroups(4);
const group = (id) => groups.find((g) => g.id === id);
const inside = (x, id) => {
  const g = group(id);
  expect(x).toBeGreaterThanOrEqual(g.from);
  expect(x).toBeLessThanOrEqual(g.to);
};

describe('the left of the line', () => {
  it('starts the lanes at the left edge of the hall\'s first column, where the workshops already are', () => {
    expect(group('lanes').from).toBeCloseTo(workshopX(0, 4) - (WORKSHOP.width + WORKSHOP.gap) / 2);
  });

  it('puts the booth first, in its stretch, on the line', () => {
    inside(BOOTH.x, 'booth');
    expect(BOOTH.z).toBe(LINE.z);
  });

  it('puts kaRAGan, atril, Karajan and his console in the team\'s stretch, in that order, on the line', () => {
    const xs = [CREW.rag.x, STAND.x, CREW.conductor.x, CONSOLE.x];
    for (const x of xs) inside(x, 'team');
    for (const [a, b] of xs.slice(1).map((x, i) => [xs[i], x])) expect(b).toBeGreaterThan(a);
    for (const z of [CREW.rag.z, STAND.z, CREW.conductor.z]) expect(z).toBe(LINE.z);
    expect(Math.abs(CONSOLE.z - LINE.z)).toBeLessThan(0.8);
  });

  it('puts every piece, the Sentinel too, in the pieces\' stretch, in the film\'s order, a post apart, on the line', () => {
    // KJC-TSK-1869, 1875: TDD's and Sonar's lights are in each workshop; KJC-TSK-1873: the lookout's three, then the posts.
    const xs = [...LOOKOUT_PIECES.map((id) => lookoutAt(id).x), ...ROW_POSTS.map(postX)];
    for (const x of xs) inside(x, 'pieces');
    for (const [a, b] of xs.slice(1).map((x, i) => [xs[i], x])) expect(b - a).toBeGreaterThan(1);
    expect(POST.z).toBe(LINE.z);
    expect(SENTINEL_POST.x).toBe(lookoutAt('sentinel').x);
    expect(SENTINEL_POST.z).toBe(LINE.z);
  });

  // KJC-TSK-1842 (the maintainer's sketch, 2026-11-28): Karajan's side is the back row, the lanes in front.
  it('keeps Karajan\'s side in the back row, behind the lanes\' workshops', () => {
    for (const z of [BOOTH.z, CREW.rag.z, STAND.z, CREW.conductor.z, POST.z]) expect(z).toBeLessThan(WORKSHOP.z - WORKSHOP.depth / 2);
  });
});
