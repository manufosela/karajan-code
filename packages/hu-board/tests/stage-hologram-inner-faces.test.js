// KJC-TSK-1974 (ADR 0081): the hologram's beam is drawn front side only, so its inner faces must be in the
// geometry: each wound the other way and with its normal turned in, or it would not be seen from inside.
import { describe, expect, it } from 'vitest';
import * as THREE from '../public/stage/three-stage.min.js';

// The glyph paints on a canvas: a stand-in that only takes the calls.
globalThis.document ??= {
  createElement: () => ({ width: 0, height: 0, getContext: () => new Proxy({}, { get: (t, k) => t[k] ?? (() => {}), set: () => true }) }),
};
const { createHologram } = await import('../public/stage/hologram.js');

const { geometry } = createHologram('🐙', 0xd97757).children.find((o) => !o.material.map);
const { position, normal, color } = geometry.attributes;
const vector = (attribute, i) => new THREE.Vector3().fromBufferAttribute(attribute, i);
const faces = Array.from({ length: geometry.index.count / 3 }, (_, f) => [0, 1, 2].map((k) => geometry.index.getX(f * 3 + k)));
const winding = ([a, b, c]) => vector(position, b).sub(vector(position, a)).cross(vector(position, c).sub(vector(position, a)));
// The beam is the fainter of the two parts (its vertex alpha); its sides look straight out from the axis or in to it.
const faintest = Math.min(...Array.from({ length: color.count }, (_, i) => color.getW(i)));
const beam = faces.filter(([a]) => color.getW(a) === faintest);
const outwards = (face) => winding(face).dot(vector(position, face[0]).setY(0)) > 0;

describe("the inner faces of a host hologram's beam", () => {
  it('winds every face the way its normals look', () => {
    for (const face of faces) {
      for (const i of face) expect(winding(face).dot(vector(normal, i))).toBeGreaterThan(0);
    }
  });

  it('has as many beam faces looking in as looking out', () => {
    expect(beam).toHaveLength(128);
    expect(beam.filter(outwards)).toHaveLength(64);
  });
});
