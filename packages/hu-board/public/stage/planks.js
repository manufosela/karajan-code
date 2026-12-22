// HU-6000: where the planks of a wooden workshop pad lie, in the pad's own frame. Pure: hall.js
// builds the meshes.

// In metres; the gap is thin so the lit floor under it does not show as pale lines from the stage's camera.
const PLANK = { row: 0.3, length: 2.4, gap: 0.008 };
// Where each row makes its first cut: neighbouring rows never join at the same place.
const FIRST_CUT = [0.8, 1.6, 2.4];
const TONES = 3;

/** The spans of one row, `[start, end]` from the pad's left edge, `gap` apart. */
function rowSpans(width, row) {
  const cuts = [];
  for (let cut = FIRST_CUT[row % FIRST_CUT.length]; cut < width - PLANK.gap; cut += PLANK.length) cuts.push(cut);
  const edges = [-PLANK.gap / 2, ...cuts, width + PLANK.gap / 2];
  return edges.slice(1).map((end, i) => [edges[i] + PLANK.gap / 2, end - PLANK.gap / 2]);
}

/** The planks `{ x, z, width, depth, tone }` that cover a pad of `width` x `depth` metres. */
export function plankLayout({ width, depth }) {
  const rows = Math.max(1, Math.round(depth / PLANK.row));
  const rowDepth = (depth - (rows - 1) * PLANK.gap) / rows;
  return Array.from({ length: rows }, (_, row) => {
    const z = -depth / 2 + rowDepth / 2 + row * (rowDepth + PLANK.gap);
    return rowSpans(width, row).map(([start, end], i) => ({
      x: -width / 2 + (start + end) / 2, z, width: end - start, depth: rowDepth, tone: (row + i) % TONES,
    }));
  }).flat();
}
