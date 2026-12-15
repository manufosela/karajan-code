// KJC-TSK-1948 (ADR 0081 phase 2): many labels on one canvas, one cell each, so the pieces that carry
// text share one texture (and one draw call) instead of one texture per piece.
import * as THREE from 'three';

/**
 * One canvas with a cell per label in a near-square grid. `paint(ctx, label, x, y, width, height)` draws
 * one label in its cell. Returns the texture and `cellOf(i)`, the UV rectangle of label i, inset by half
 * a texel so filtering does not bleed into the neighbour cell.
 */
export function labelAtlas(labels, { width, height }, paint) {
  const cols = Math.max(1, Math.ceil(Math.sqrt(labels.length)));
  const rows = Math.max(1, Math.ceil(labels.length / cols));
  const W = cols * width;
  const H = rows * height;
  const canvas = Object.assign(document.createElement('canvas'), { width: W, height: H });
  const ctx = canvas.getContext('2d');
  labels.forEach((label, i) => paint(ctx, label, (i % cols) * width, Math.floor(i / cols) * height, width, height));
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const cellOf = (i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    return {
      u0: (col * width + 0.5) / W,
      u1: ((col + 1) * width - 0.5) / W,
      v0: 1 - ((row + 1) * height - 0.5) / H,
      v1: 1 - (row * height + 0.5) / H,
    };
  };
  return { texture, cellOf };
}

/** Rewrites the uv of `geometry` from 0..1 into the rectangle `cell`, in place; returns the geometry. */
export function toCell(geometry, { u0, v0, u1, v1 }) {
  const uv = geometry.attributes.uv;
  for (let k = 0; k < uv.count; k++) uv.setXY(k, u0 + uv.getX(k) * (u1 - u0), v0 + uv.getY(k) * (v1 - v0));
  uv.needsUpdate = true;
  return geometry;
}
