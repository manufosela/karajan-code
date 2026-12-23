// KJC-TSK-1565 (ADR 0056, decided by the maintainer on 2026-11-12): a person's avatar is one
// colour of their own (KJC-TSK-1603), which marks the backpack of all their robots; no colour per
// role, no emblem. Pure, so the board (to keep it) and the scene (to draw and pick it) agree.

/** The roles a robot of the scene can have (workers.js seats the first four); an older avatar's colours were by role. */
export const ROLES = ['host', 'coder', 'reviewer', 'solomon', 'subagent'];

const HEX = /^#[\da-f]{6}$/i;
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** KJC-TSK-1570: the colour the picker shows before one is chosen (workers.js, an unknown agent's). */
const PLAIN = '#c0c8d0';

/** KJC-TSK-1570: what the panel's form saves: the person's colour when ticked as their own. */
export function avatarFromForm(entries) {
  const form = new Map(entries);
  return cleanAvatar({ color: form.has('own-color') ? form.get('color') : null });
}

/** KJC-TSK-1570: how the panel's form starts from a saved avatar (or none). */
export function formOf(avatar) {
  const { color } = cleanAvatar(avatar);
  return { own: color !== null, color: color ?? PLAIN };
}

/** KJC-TSK-1569: a teammate's robot brings its owner's avatar (cleaned); an own one wears `own`. */
export const avatarFor = (worker, own) => (worker.avatar ? cleanAvatar(worker.avatar) : own);

/** KJC-TSK-1603: the person's colour as a number, which marks all their robots; null without one. */
export const ownerColor = (avatar) => (avatar?.color ? Number.parseInt(avatar.color.slice(1), 16) : null);

const isHex = (value) => typeof value === 'string' && HEX.test(value);

/**
 * Only a #rrggbb colour; anything else (an emblem an older kj saved or sends too) is dropped.
 * KJC-TSK-1603: one colour per person; a colour per role, saved before or sent by an older kj,
 * becomes the host's, else the first.
 */
export function cleanAvatar(value) {
  if (!isObject(value)) return { color: null };
  const legacy = isObject(value.colors) ? value.colors : {};
  const given = isHex(value.color) ? value.color : ROLES.map((role) => legacy[role]).find(isHex);
  return { color: given ? given.toLowerCase() : null };
}
