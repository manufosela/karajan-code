// KJC-TSK-1854: which bulb the post lights. KJC-TSK-1947: with the stage's own three (vitest aliases it),
// since the post's fixed parts are merged; the bulbs are its sphere meshes, red on top, green at the bottom.
import { describe, expect, it } from 'vitest';

import { createTrafficLightPost } from '../public/stage/traffic-light-post.js';

describe('the lamps of the TDD post', () => {
  it('is dark at rest and lights one bulb, red over amber over green', () => {
    const post = createTrafficLightPost();
    const bulbs = post.group.children
      .filter((m) => m.geometry?.type === 'SphereGeometry')
      .toSorted((a, b) => b.position.y - a.position.y)
      .map((mesh) => ({ y: mesh.position.y, material: mesh.material }));
    expect(bulbs).toHaveLength(3);
    const lit = (...levels) => { post.setLight(...levels); return bulbs.map((b) => b.material.emissive.getHex() > 0); };
    expect(bulbs[0].y).toBeGreaterThan(bulbs[2].y);
    expect(lit(0)).toEqual([false, false, false]);
    expect(lit(1)).toEqual([false, false, true]);
    expect(lit(1, 0, 1)).toEqual([false, true, false]);
    expect(lit(1, 1, 1)).toEqual([true, false, false]);
    expect(lit(0)).toEqual([false, false, false]);
  });
});
