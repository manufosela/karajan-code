// KJC-TSK-2042 (ADR 0081 phase 2): the shadow pass draws a light double of a rigged body, not the body. Its
// triangles are the body's own, with the vertices of one bone that fall in one cell of space standing for a
// single one, so the shadow map draws a fraction of the triangles. No THREE here: it reads and writes geometries.

// The cell of the weld, in the body's own units. The shadows are redone ten times a second and blurred; a
// vertex moves less than a cell on each axis (it and the one that stands for it are in the same cube), under
// 0.16 units, 8 cm at the crew's scale, and that does not show.
export const SHADOW_CELL = 0.16;

/** The part of the index three draws: the drawRange, never what lies outside it (an old double). */
export function drawnIndex(geometry) {
  const { array } = geometry.index;
  const { start, count } = geometry.drawRange;
  return array.subarray(start, Math.min(array.length, start + count));
}

/** The key of a vertex: its bone (every vertex of these bodies hangs from one) and its place rounded to `cell`. */
function vertexKey(geometry, i, cell) {
  const p = geometry.attributes.position;
  const bone = geometry.attributes.skinIndex.getX(i);
  return `${bone}:${Math.round(p.getX(i) / cell)}:${Math.round(p.getY(i) / cell)}:${Math.round(p.getZ(i) / cell)}`;
}

/**
 * The key of a face of three different vertices: turned so that the least goes first, never reordered, so a face
 * and its reverse keep two keys. skinnedParts() gives a two-sided cloth its back faces (backOf) and the shadow
 * pass culls one winding: a sheet or an open costume that kept one would cast no shadow when lit from behind.
 */
function faceKey(a, b, c) {
  if (a < b && a < c) return `${a},${b},${c}`;
  if (b < c) return `${b},${c},${a}`;
  return `${c},${a},${b}`;
}

/**
 * The indices of the double of `geometry`'s drawn body: its own vertices, three per triangle in the winding it
 * had, the last vertex drawn of each key standing for all of its key; triangles that repeat a vertex go and, of
 * those with the same three in the same winding, one stays. The geometry does not change.
 * @param {object} geometry indexed, with position and skinIndex.
 * @param {number} cell the side of the weld cube.
 * @returns {number[]}
 */
export function shadowIndex(geometry, cell) {
  const source = drawnIndex(geometry);
  const stand = new Map();
  const result = [];
  const seen = new Set();
  // The vertex of each key that stands for it is the latest one drawn: the clothes a robot absorbs come after
  // its body in the index, so a new piece is never swallowed by an older one in the same place.
  for (const i of source) stand.set(vertexKey(geometry, i, cell), i);
  const standFor = (i) => stand.get(vertexKey(geometry, i, cell));
  for (let t = 0; t + 2 < source.length; t += 3) {
    const [a, b, c] = [standFor(source[t]), standFor(source[t + 1]), standFor(source[t + 2])];
    if (a === b || b === c || a === c) continue;
    const id = faceKey(a, b, c);
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(a, b, c);
  }
  return result;
}

/**
 * Puts the double behind the drawn body in one index and draws the body alone: the double's start and count
 * are kept on `geometry.userData.shadowDouble`.
 */
export function addShadowDouble(geometry, cell = SHADOW_CELL) {
  const body = Array.from(drawnIndex(geometry));
  const double = shadowIndex(geometry, cell);
  geometry.setIndex([...body, ...double]);
  geometry.setDrawRange(0, body.length);
  geometry.userData.shadowDouble = { start: body.length, count: double.length };
}

/**
 * Makes `mesh` draw the double in the shadow pass and the body otherwise. Robots of one template share its
 * geometry on purpose (one copy of its buffers in the graphics card): three draws one object at a time and
 * calls onAfterShadow right after its shadow draw, so the range is back before anyone else draws.
 */
export function hookShadowDouble(mesh) {
  mesh.onBeforeShadow = () => {
    const { start, count } = mesh.geometry.userData.shadowDouble;
    mesh.geometry.setDrawRange(start, count);
  };
  mesh.onAfterShadow = () => {
    mesh.geometry.setDrawRange(0, mesh.geometry.userData.shadowDouble.start);
  };
}
