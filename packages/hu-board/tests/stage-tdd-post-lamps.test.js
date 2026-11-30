// KJC-TSK-1854: which bulb the post lights. three.js only loads in the browser, so it is faked here.
import { describe, expect, it, vi } from 'vitest';

vi.mock('three', () => {
  class Node { position = { set: (x, y) => { this.y = y; } }; children = []; add(...nodes) { this.children.push(...nodes); } }
  class Shape {}
  class Material {
    glow = 0;
    emissive = { set: (hex) => ({ multiplyScalar: (k) => { this.glow = hex * k; } }) };
  }
  class Mesh extends Node { constructor(geometry, material) { super(); this.material = material; } }
  return { Group: Node, Mesh, MeshStandardMaterial: Material, CylinderGeometry: Shape, BoxGeometry: Shape, SphereGeometry: Shape };
});

const { createTrafficLightPost } = await import('../public/stage/traffic-light-post.js');

describe('the lamps of the TDD post', () => {
  it('is dark at rest and lights one bulb, red over amber over green', () => {
    const post = createTrafficLightPost();
    // The three bulbs are the last meshes added: red, amber, green.
    const bulbs = post.group.children.slice(-3);
    const lit = (...levels) => { post.setLight(...levels); return bulbs.map((b) => b.material.glow > 0); };
    expect(bulbs[0].y).toBeGreaterThan(bulbs[2].y);
    expect(lit(0)).toEqual([false, false, false]);
    expect(lit(1)).toEqual([false, false, true]);
    expect(lit(1, 0, 1)).toEqual([false, true, false]);
    expect(lit(1, 1, 1)).toEqual([true, false, false]);
    expect(lit(0)).toEqual([false, false, false]);
  });
});
