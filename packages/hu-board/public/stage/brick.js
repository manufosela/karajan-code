// HU-6005: the back wall's brick, a running bond canvas tile repeated over the wall.
import * as THREE from 'three';
import { REPEAT_WRAPPING } from './concrete.js';
import { seeded } from './seeded.js';

/** 16 bricks of 0.32 m by 32 rows of 0.1 m, at 200 px a metre. */
const TILE = { width: 5.12, height: 3.2, columns: 16, rows: 32, px: { width: 1024, height: 640 } };
const MORTAR = { px: 3, colour: '#4b3a33' };
const DARK = [0x80, 0x48, 0x3a];
const LIGHT = [0xa2, 0x6a, 0x4a];

/** A red-brown between the two, kept off the extremes so no brick stands out. */
const brickColour = (t) => `rgb(${DARK.map((from, i) => Math.round(from + (LIGHT[i] - from) * (0.15 + t * 0.7))).join(', ')})`;

/** Every other row is shifted half a brick; the one cut by the edge is finished at the other side. */
function paintBricks(ctx, next) {
  const width = TILE.px.width / TILE.columns;
  const height = TILE.px.height / TILE.rows;
  for (let row = 0; row < TILE.rows; row++) {
    for (let column = 0; column < TILE.columns; column++) {
      const x = (column + (row % 2) / 2) * width;
      ctx.fillStyle = brickColour(next());
      for (const at of x + width > TILE.px.width ? [x, x - TILE.px.width] : [x]) {
        ctx.fillRect(at, row * height, width - MORTAR.px, height - MORTAR.px);
      }
    }
  }
}

/** The brick of a wall `width` x `height` metres. */
export function brickTexture(width, height) {
  const canvas = Object.assign(document.createElement('canvas'), TILE.px);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = MORTAR.colour;
  ctx.fillRect(0, 0, TILE.px.width, TILE.px.height);
  paintBricks(ctx, seeded(6005));
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = REPEAT_WRAPPING;
  texture.wrapT = REPEAT_WRAPPING;
  texture.repeat.set(width / TILE.width, height / TILE.height);
  return texture;
}
