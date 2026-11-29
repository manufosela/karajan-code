// KJC-TSK-1853: the TDD inspector's traffic light: red, amber and green, off at rest. Pure:
// rest.js decides the lamp, costumed-piece.js lights it.
/** A run that never reports its end stops looking busy after this. */
export const RUNNING_MS = 10 * 60 * 1000;
/** A green or red result stays lit this long. */
export const LIT_MS = 5 * 60 * 1000;

/** The lamp a TDD check means at `now`: 'amber', 'green', 'red' or null (off). */
export function tddLamp(check, now) {
  if (!check?.at) return null;
  const age = now - Date.parse(check.at);
  if (check.outcome === 'running') return age < RUNNING_MS ? 'amber' : null;
  if (age >= LIT_MS) return null;
  return { pass: 'green', refuse: 'red' }[check.outcome] ?? null;
}

/** The three lamps, one of them 1 for the lit `lamp`. */
export function lampLevels(lamp) {
  return { red: lamp === 'red' ? 1 : 0, amber: lamp === 'amber' ? 1 : 0, green: lamp === 'green' ? 1 : 0 };
}
