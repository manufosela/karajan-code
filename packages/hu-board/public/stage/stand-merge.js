// KJC-TSK-1976 (ADR 0081): the atril's meshes merged from outside, since cast/ is a checked copy.
import { mergeByRole } from './role-merge.js';

const meshes = (o) => o.children.filter((c) => c.isMesh);
const holders = (o) => o.children.filter((c) => !c.isMesh);

/**
 * Merges what `createStand` built into one mesh for its fixed parts, one per arm and one for the eyes.
 * Relies on the structure of cast/stand.js and cast/parts.js: the group holds the legs, the pole and the
 * desk; the desk holds the board, the lip, the textured sheets and plate (which the role merge skips), the
 * hinge (textured meshes), the face (the visor and the eyes group) and the two shoulders (bone and hand).
 */
export function mergeStand({ group }) {
  const [desk] = holders(group);
  const face = holders(desk).find((o) => holders(o).length > 0);
  const [eyes] = holders(face);
  const shoulders = holders(desk).filter((o) => o !== face && meshes(o).every((m) => !m.material.map));
  mergeByRole(group, [...meshes(group), ...meshes(desk), ...meshes(face)]);
  for (const moving of [...shoulders, eyes]) mergeByRole(moving, [moving]);
}
