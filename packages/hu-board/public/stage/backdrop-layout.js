// HU-6005: where the workshop's back wall and what stands against it go, in metres. Pure and seeded.
import { seeded } from './seeded.js';

export const WALL_Z = -4.2;
const WALL = { height: 4.6, depth: 0.3 };
const FRONT_Z = WALL_Z + WALL.depth / 2;
/** A window, with its shelf under it and a plant beside, about every `BAY` metres; a pillar between bays. */
const BAY = 6;
const WINDOW = { y: 2.9, width: 3.2, height: 2.1 };
const PILLAR = { width: 0.3, depth: 0.12 };
const SHELF = { width: 2.6, depth: 0.5, boards: [0.3, 0.95], thickness: 0.05 };
const CRATE = { width: 0.46, depth: 0.42, minHeight: 0.28, maxHeight: 0.46, colours: [0x2f7dbd, 0xe0a32e, 0xc9503c, 0x4f9a63] };
const PLANT = { offset: 1.75, radius: 0.5, z: WALL_Z + 0.7 };
/** A plant's two rings of leaves: one leans some 55 degrees out, the other, `rise` over the pot's rim, is almost upright. */
const RINGS = [{ fewest: 7, rise: 0, tilt: 0.96, length: 0.5 }, { fewest: 5, rise: 0.07, tilt: 0.28, length: 0.6 }];

/** The 3 to 5 crates on the top board of the shelf at `x`, side by side, each a bit turned. */
function cratesOn(x, z, next) {
  const count = 3 + Math.floor(next() * 3);
  const slot = (SHELF.width - 0.1) / count;
  const top = SHELF.boards[1] + SHELF.thickness / 2;
  return Array.from({ length: count }, (_, i) => {
    const height = CRATE.minHeight + next() * (CRATE.maxHeight - CRATE.minHeight);
    const colour = CRATE.colours[Math.floor(next() * CRATE.colours.length)];
    const cx = x + (i - (count - 1) / 2) * slot;
    return { x: cx, y: top + height / 2, z, width: CRATE.width, depth: CRATE.depth, height, colour, yaw: (next() - 0.5) * 0.3 };
  });
}

/** A plant at `x`: 12 to 16 leaves (a ring has its `fewest` to two more), each with its own lean, length and green. */
function plantAt(x, next) {
  const leaves = RINGS.flatMap(({ fewest, rise, tilt, length }) => {
    const count = fewest + Math.floor(next() * 3);
    return Array.from({ length: count }, (_, i) => ({
      rise,
      yaw: ((i + next() * 0.5) / count) * Math.PI * 2,
      tilt: tilt + (next() - 0.5) * 0.1,
      length: length + (next() - 0.5) * 0.06,
      tone: i % 2,
    }));
  });
  return { x, z: PLANT.z, radius: PLANT.radius, leaves };
}

/** The backdrop over a floor `width` wide centred at `x`. */
export function backdropLayout({ x, width }) {
  const next = seeded(6005);
  const bays = Math.max(1, Math.round(width / BAY));
  const step = width / bays;
  const left = x - width / 2;
  const centres = Array.from({ length: bays }, (_, i) => left + (i + 0.5) * step);
  const shelfZ = FRONT_Z + SHELF.depth / 2 + 0.03;
  return {
    wall: { x, z: WALL_Z, width, ...WALL },
    windows: centres.map((cx) => ({ x: cx, z: FRONT_Z, ...WINDOW })),
    pillars: Array.from({ length: bays - 1 }, (_, i) => ({ x: left + (i + 1) * step, z: FRONT_Z + PILLAR.depth / 2, height: WALL.height, ...PILLAR })),
    shelves: centres.map((cx) => ({ x: cx, z: shelfZ, ...SHELF })),
    crates: centres.flatMap((cx) => cratesOn(cx, shelfZ, next)),
    plants: centres.map((cx) => plantAt(cx + PLANT.offset, next)),
  };
}
