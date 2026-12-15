// KJC-TSK-1948: the label atlas lays labels out in a near-square grid and maps a geometry into one cell.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { labelAtlas, toCell } from '../public/stage/label-atlas.js';
import * as THREE from '../public/stage/three-stage.min.js';

let canvas;
beforeEach(() => {
  canvas = { getContext: () => ({}) };
  vi.stubGlobal('document', { createElement: () => canvas });
});
afterEach(() => vi.unstubAllGlobals());

describe('labelAtlas', () => {
  it('sizes the canvas as a near-square grid and paints each label once in its own cell', () => {
    const calls = [];
    labelAtlas(['a', 'b', 'c', 'd', 'e'], { width: 10, height: 20 }, (_, label, x, y, w, h) => calls.push([label, x, y, w, h]));
    expect([canvas.width, canvas.height]).toEqual([30, 40]);
    expect(calls).toEqual([['a', 0, 0, 10, 20], ['b', 10, 0, 10, 20], ['c', 20, 0, 10, 20], ['d', 0, 20, 10, 20], ['e', 10, 20, 10, 20]]);
  });

  it('gives each cell a UV rectangle inset by half a texel', () => {
    const { cellOf } = labelAtlas(['a', 'b'], { width: 10, height: 10 }, () => {});
    const first = cellOf(0);
    expect(first.u0).toBeCloseTo(0.5 / 20);
    expect(first.u1).toBeCloseTo(9.5 / 20);
    expect(first.v1).toBeCloseTo(1 - 0.5 / 10);
  });
});

describe('toCell', () => {
  it('rewrites the uv of a geometry into the rectangle, in place', () => {
    const box = new THREE.BoxGeometry(1, 1, 1);
    expect(toCell(box, { u0: 0.25, v0: 0.5, u1: 0.5, v1: 1 })).toBe(box);
    for (let k = 0; k < box.attributes.uv.count; k++) {
      expect(box.attributes.uv.getX(k)).toBeGreaterThanOrEqual(0.25);
      expect(box.attributes.uv.getX(k)).toBeLessThanOrEqual(0.5);
      expect(box.attributes.uv.getY(k)).toBeGreaterThanOrEqual(0.5);
    }
  });
});
