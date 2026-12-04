// KJC-TSK-1853: TDD's traffic light: red, amber and green, off at rest. Pure:
// rest.js decides the lamp, traffic-light-post.js builds and lights it.
import { WORKSHOP } from './hall-sizes.js';
/** KJC-TSK-1854: its sizes in metres, about a crew robot's height; a lamp is its y from the housing's centre. */
export const TRAFFIC_LIGHT_POST = Object.freeze({
  pole: Object.freeze({ height: 0.66, radius: 0.07 }),
  housing: Object.freeze({ width: 0.52, height: 1.26, depth: 0.36 }),
  lampRadius: 0.17,
  lamps: Object.freeze({ red: 0.4, amber: 0, green: -0.4 }),
});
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

/** KJC-TSK-1868: a workshop's own light, in its frame: the back right corner, clear of the belt and the gates strip. */
export const LANE_LIGHT = Object.freeze({ x: WORKSHOP.width / 2 - 0.3, z: -WORKSHOP.depth / 2 + 0.45, scale: 0.6 });

/** KJC-TSK-1868: each lane's lamp from its own last TDD check; {} for no lanes. */
export function laneLamps(lanes, now) {
  return Object.fromEntries((lanes ?? []).map((lane) => [lane.lane, tddLamp(lane.checks?.tdd, now)]));
}

/** KJC-TSK-1872: the lamp a Sonar check means at `now`: 'blue' while it runs, 'green' or 'red' after, else null. */
export function sonarLamp(check, now) {
  if (!check?.at) return null;
  const age = now - Date.parse(check.at);
  if (check.outcome === 'running') return age < RUNNING_MS ? 'blue' : null;
  if (age >= LIT_MS) return null;
  return { pass: 'green', refuse: 'red' }[check.outcome] ?? null;
}

/** KJC-TSK-1872: each lane's Sonar lamp from its own last Sonar check; {} for no lanes. */
export function laneSonarLamps(lanes, now) {
  return Object.fromEntries((lanes ?? []).map((lane) => [lane.lane, sonarLamp(lane.checks?.sonar, now)]));
}

/** KJC-TSK-1872: a workshop's Sonar light, beside its TDD light. */
export const SONAR_LIGHT = Object.freeze({ x: LANE_LIGHT.x - 0.6, z: LANE_LIGHT.z, scale: LANE_LIGHT.scale });
