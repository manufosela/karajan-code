import { describe, expect, it } from 'vitest';

import { glide } from '../public/stage/gentle.js';
import { HAND_MS, RAGAN_WALK_MS, raganAt } from '../public/stage/ragan.js';

const xOf = () => 6;
const zOf = () => 3;
const pointBetween = (from, to, k) => ({ x: from.x + (to.x - from.x) * k, z: from.z + (to.z - from.z) * k });

describe('kaRAGan glides without changing its schedule', () => {
  it('eases the outbound and return answer trips and hands over on time', () => {
    const rag = { lane: 'main', at: 1000 };
    const start = rag.at;
    const home = raganAt(null, start, xOf, zOf);
    const bench = raganAt(rag, start + RAGAN_WALK_MS, xOf, zOf);
    for (const k of [0.05, 0.2, 0.8, 0.95]) {
      expect(raganAt(rag, start + k * RAGAN_WALK_MS, xOf, zOf)).toMatchObject(pointBetween(home, bench, glide(k)));
      expect(raganAt(rag, start + RAGAN_WALK_MS + HAND_MS + k * RAGAN_WALK_MS, xOf, zOf)).toMatchObject(pointBetween(bench, home, glide(k)));
    }
    expect(bench.walking).toBe(false);
    expect(raganAt(rag, start + RAGAN_WALK_MS + HAND_MS, xOf, zOf).walking).toBe(true);
    expect(raganAt(rag, start + 2 * RAGAN_WALK_MS + HAND_MS, xOf, zOf)).toMatchObject({ x: home.x, z: home.z, walking: false });
  });

  it('eases the indexing trip in both directions while typing on schedule', () => {
    const index = { lane: 'main', at: 1000, end: 10000 };
    const home = raganAt(null, 0, xOf, zOf);
    const bench = raganAt(null, index.at + RAGAN_WALK_MS, xOf, zOf, index);
    for (const k of [0.05, 0.2, 0.8, 0.95]) {
      expect(raganAt(null, index.at + k * RAGAN_WALK_MS, xOf, zOf, index)).toMatchObject(pointBetween(home, bench, glide(k)));
      expect(raganAt(null, index.end + k * RAGAN_WALK_MS, xOf, zOf, index)).toMatchObject(pointBetween(bench, home, glide(k)));
    }
    expect(bench).toMatchObject({ walking: false, typing: true, since: index.at + RAGAN_WALK_MS });
    expect(raganAt(null, index.end, xOf, zOf, index)).toMatchObject({ walking: true, typing: false });
    expect(raganAt(null, index.end + RAGAN_WALK_MS, xOf, zOf, index)).toMatchObject({ x: home.x, z: home.z, walking: false });
  });
});
