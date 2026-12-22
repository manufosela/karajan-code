// HU-6000: the workshop's concrete floor, one 8 x 8 m canvas tile repeated over a hall.
import * as THREE from 'three';

const TILE = { metres: 8, px: 512 };
// Three's repeat wrapping by value: the film's trimmed copy of three does not export its name (ADR 0082).
const REPEAT_WRAPPING = 1000;
const BASE = '#6d6a66';
// Few stains and faint ones, a light and a dark in turn (`alpha` at the centre, radii in px): more of them pile
// up into spots, which show as a pattern once the tile repeats.
const STAINS = { count: 12, minRadius: 60, maxRadius: 200, tones: [{ rgb: '255, 246, 234', alpha: 0.03 }, { rgb: '28, 22, 16', alpha: 0.05 }] };
const GRAINS = { count: 9000, colours: ['#726f6b', '#686561', '#706c67'] };
const JOINT = { px: 3, colour: '#54514d' };

/** A seeded generator (Park and Miller's): the floor is the same drawing every time. */
function seeded(seed) {
  let state = seed;
  return () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
}

/** Where a stain at `at` is drawn along one axis: there, and past each edge of the tile it crosses. */
const wrapped = (at, radius) => [at - TILE.px, at, at + TILE.px].filter((p) => p + radius > 0 && p - radius < TILE.px);

/** One stain, which fades out to its rim. */
function paintStain(ctx, x, y, radius, { rgb, alpha }) {
  const fade = ctx.createRadialGradient(x, y, 0, x, y, radius);
  fade.addColorStop(0, `rgba(${rgb}, ${alpha})`);
  fade.addColorStop(1, `rgba(${rgb}, 0)`);
  ctx.fillStyle = fade;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

/** Soft stains all over the tile, wrapped so its repeats show no cut. */
function paintStains(ctx, next) {
  const { count, minRadius, maxRadius, tones } = STAINS;
  for (let i = 0; i < count; i++) {
    const [x, y, radius] = [next() * TILE.px, next() * TILE.px, minRadius + next() * (maxRadius - minRadius)];
    for (const cx of wrapped(x, radius)) {
      for (const cy of wrapped(y, radius)) paintStain(ctx, cx, cy, radius, tones[i % tones.length]);
    }
  }
}

/** The fine grain of the aggregate. */
function paintGrain(ctx, next) {
  for (let i = 0; i < GRAINS.count; i++) {
    ctx.fillStyle = GRAINS.colours[i % GRAINS.colours.length];
    ctx.fillRect(Math.floor(next() * TILE.px), Math.floor(next() * TILE.px), 1, 1);
  }
}

/** The expansion joints, one every 4 m both ways: at the tile's edge, which its repeats close, and at its middle. */
function paintJoints(ctx) {
  ctx.fillStyle = JOINT.colour;
  for (const at of [0, TILE.px / 2]) {
    ctx.fillRect(0, at, TILE.px, JOINT.px);
    ctx.fillRect(at, 0, JOINT.px, TILE.px);
  }
}

/** The concrete of a floor `width` x `depth` metres. */
export function concreteTexture(width, depth) {
  const canvas = Object.assign(document.createElement('canvas'), { width: TILE.px, height: TILE.px });
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = BASE;
  ctx.fillRect(0, 0, TILE.px, TILE.px);
  const next = seeded(6000);
  paintStains(ctx, next);
  paintGrain(ctx, next);
  paintJoints(ctx);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = REPEAT_WRAPPING;
  texture.wrapT = REPEAT_WRAPPING;
  texture.repeat.set(width / TILE.metres, depth / TILE.metres);
  return texture;
}
