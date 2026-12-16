// KJC-TSK-1974 (ADR 0081): a host's hologram (KJC-TSK-1601) draws its base and its beam of light as one
// mesh, and its glyph apart: 2 draw calls instead of 3 for every host. Both glows add light in the host's
// colour; one material at full opacity, each vertex coloured by its part's colour times its old opacity,
// adds exactly the same light. The beam was seen from both sides, so its faces are there both ways round.
import { describe, expect, it } from 'vitest';
import * as THREE from '../public/stage/three-stage.min.js';

// The glyph paints on a canvas: a stand-in that only takes the calls.
globalThis.document ??= {
  createElement: () => ({ width: 0, height: 0, getContext: () => new Proxy({ measureText: () => ({ width: 0 }) }, { get: (t, k) => t[k] ?? (() => {}), set: () => true }) }),
};
const { createHologram, HALO_Y } = await import('../public/stage/hologram.js');

const COLOR = 0xd97757;
const drawn = (root) => {
  const out = [];
  root.traverseVisible((o) => { if (o.isMesh) out.push(o); });
  return out;
};
const triangles = (m) => (m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count) / 3;

describe("a host's hologram", () => {
  const hologram = createHologram('🐙', COLOR);
  const meshes = drawn(hologram);
  const glow = meshes.find((m) => !m.material.map);
  const face = meshes.find((m) => m.material.map);

  it('stands over the head and draws two meshes: its glow and its glyph', () => {
    expect(HALO_Y).toBe(3.75);
    expect(hologram.position.y).toBe(HALO_Y);
    expect(meshes).toHaveLength(2);
    expect(face.position.y).toBeCloseTo(0.6);
  });

  it('adds light as the base and the beam did: additive, see-through, writing no depth, at full opacity', () => {
    expect(glow.material.blending).toBe(THREE.AdditiveBlending);
    expect(glow.material.transparent).toBe(true);
    expect(glow.material.depthWrite).toBe(false);
    expect(glow.material.opacity).toBe(1);
    expect(glow.material.vertexColors).toBe(true);
    expect(glow.material.side).toBe(THREE.FrontSide);
  });

  // codex on #5815: the renderer tone-maps (ACES) before blending, so the old opacity must stay an alpha,
  // applied at blending as before, never baked into the colour, which tone mapping would bend.
  it('keeps the host colour on every vertex and each part\'s old opacity as its vertex alpha: 0.9 the base, 0.12 the beam', () => {
    const colors = glow.geometry.attributes.color;
    expect(colors.itemSize).toBe(4);
    const seen = new Set();
    for (let i = 0; i < colors.count; i++) seen.add([colors.getX(i), colors.getY(i), colors.getZ(i), colors.getW(i)].map((v) => v.toFixed(4)).join(','));
    const at = (alpha) => [...new THREE.Color(COLOR).toArray(), alpha].map((v) => v.toFixed(4)).join(',');
    expect([...seen].toSorted()).toEqual([at(0.9), at(0.12)].toSorted());
  });

  it('keeps the closed base, and the open beam both ways round, in the same place', () => {
    // The base: 32 sides and two caps (128 triangles); the beam: 32 open sides (64), twice.
    expect(triangles(glow)).toBe(128 + 64 * 2);
    glow.geometry.computeBoundingBox();
    const { min, max } = glow.geometry.boundingBox;
    expect(min.x).toBeCloseTo(-0.5, 3);
    expect(max.x).toBeCloseTo(0.5, 3);
    expect(min.y).toBeCloseTo(-0.025, 3);
    expect(max.y).toBeCloseTo(0.47 + 0.45, 3);
  });

  it('is the one agents-floor.js hangs over a host, which no longer builds a hologram of its own', async () => {
    const { readFileSync } = await import('node:fs');
    const floor = readFileSync(new URL('../public/stage/agents-floor.js', import.meta.url), 'utf8');
    expect(floor).toMatch(/from '\.\/hologram\.js'/);
    expect(floor).not.toMatch(/function hologram\(/);
  });
});
